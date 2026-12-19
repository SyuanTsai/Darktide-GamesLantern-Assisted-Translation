(function (root, factory) {
  const api = factory(typeof module === 'object' && module.exports ? require('./source-data-contract.js') : root.W10SourceDataContract);
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.W10SharedLoader = api;
})(typeof globalThis === 'object' ? globalThis : this, function (contract) {
  'use strict';
  const ORIGIN = 'https://darktide.tw-syuan.com';
  const CURRENT_URL = ORIGIN + '/source-data/current.json';
  const CATEGORIES = contract.CATEGORIES;
  const LIMITS = Object.freeze({
    currentBytes: 64 * 1024,
    fileBytes: 32 * 1024 * 1024,
    snapshotBytes: 64 * 1024 * 1024,
    // Allow 32 MiB beyond the retained budget for repeated shard data and transport metadata.
    downloadBytes: 96 * 1024 * 1024,
    // A snapshot can include about 670 weapon and skill requests, with up to eight running at once.
    timeoutMs: 90000
  });
  const CURRENT_TIMEOUT_MS = 30000;
  const WEB_MANIFEST_BYTES = 512 * 1024; // Must match the Web MAX_SOURCE_MANIFEST_BYTES.
  const WEB_WEAPON_FILE_BYTES = 16 * 1024 * 1024; // Must match the Web MAX_DOMAIN_BYTES.
  const SHARD_CONCURRENCY = 8;
  const SKILLS_INDEX_PATH = 'domains/skills-index.json';
  const SKILL_PATH = /^domains\/skills\/[A-Za-z0-9._-]+\.json$/;
  const WEAPONS_INDEX_PATH = 'domains/weapons-index.json';
  const LEGACY_WEAPON_FAMILIES_PATH = 'domains/weapon-families.json';
  const WEAPON_SHARD_PATH = /^domains\/weapons\/[A-Za-z0-9._-]{1,40}-[a-f0-9]{16}\.json$/;
  const WEAPON_DOMAIN_PATH = /^domains\/(?:weapons\/|weapons(?:-index)?\.json$|weapon-families\.json$)/;
  const WEAPON_DOMAIN_KINDS = new Set(['weapons-index', 'weapon-family', 'weapons', 'weapon-families']);
  const GAME_VERSION = /^\d+(?:\.\d+){1,3}$/;
  const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
  const isSha256 = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
  function fail(message, code) {
    const error = new Error(message);
    if (code) error.code = code;
    throw error;
  }

  function asBytes(value, label) {
    if (value instanceof Uint8Array) return value;
    if (value instanceof ArrayBuffer) return new Uint8Array(value);
    fail(label + ' must be raw bytes');
  }

  function arrayBufferForDigest(bytes) {
    return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  }

  async function sha256(bytes, cryptoApi) {
    if (!cryptoApi || !cryptoApi.subtle || typeof cryptoApi.subtle.digest !== 'function') {
      fail('SHA-256 crypto is unavailable');
    }
    const digest = await cryptoApi.subtle.digest('SHA-256', arrayBufferForDigest(bytes));
    return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
  }

  function decodeJson(bytes, label) {
    if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) fail(label + ' BOM is forbidden');
    let text;
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch (error) {
      fail(label + ' UTF-8 decoding failed: ' + error.message);
    }
    try {
      return JSON.parse(text);
    } catch (error) {
      fail(label + ' JSON is invalid: ' + error.message);
    }
  }

  function fixedUrl(pathname) {
    if (typeof pathname !== 'string' || !pathname.startsWith('/') || pathname.startsWith('//')
      || pathname.includes('\\') || /[?#%]/.test(pathname)) fail('package URL path is unsafe');
    const url = new URL(pathname, ORIGIN);
    if (url.origin !== ORIGIN || url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
      fail('package URL escaped the fixed production origin');
    }
    return url;
  }

  function assertJsonResponse(response, expectedUrl, label, binary = false) {
    if (!response || response.status !== 200 || response.ok !== true) {
      fail(label + ' HTTP status is not 200' + (response && Number.isInteger(response.status) ? ': ' + response.status : ''));
    }
    if (response.redirected !== false) fail(label + ' response followed a redirect');
    if (typeof response.url !== 'string' || response.url.length === 0) fail(label + ' final response URL is missing');
    let finalUrl;
    try {
      finalUrl = new URL(response.url);
    } catch (_) {
      fail(label + ' final response URL is invalid');
    }
    if (finalUrl.href !== expectedUrl.href || finalUrl.origin !== ORIGIN) fail(label + ' final response URL differs from the fixed request URL');
    if (!response.headers || typeof response.headers.get !== 'function') fail(label + ' response headers are missing');
    const contentType = response.headers.get('content-type');
    if (typeof contentType !== 'string') fail(label + ' MIME type is missing');
    const [mediaType, ...parameters] = contentType.split(';').map((part) => part.trim().toLowerCase());
    if (mediaType !== (binary ? 'application/octet-stream' : 'application/json')) fail(label + ' MIME type is invalid');
    if (binary) return;
    for (const parameter of parameters) {
      const match = /^charset\s*=\s*["']?([^"']+)["']?$/.exec(parameter);
      if (/^charset\s*=/i.test(parameter) && (!match || !['utf-8', 'utf8'].includes(match[1]))) {
        fail(label + ' MIME charset must be UTF-8');
      }
    }
  }

  function checkDownloadSize(downloaded, bytes) {
    if (downloaded.value + bytes > downloaded.limit) {
      fail('snapshot download exceeds the ' + formatByteLimit(downloaded.limit) + ' total byte limit');
    }
  }

  async function readBounded(response, label, maxBytes, downloaded, signal, sizeCode) {
    if (!response.body || typeof response.body.getReader !== 'function') fail(label + ' response body is not a readable stream');
    const reader = response.body.getReader();
    const chunks = [];
    let length = 0;
    let aborted = false;
    const cancelOnAbort = () => {
      aborted = true;
      try { Promise.resolve(reader.cancel(signal.reason)).catch(() => {}); } catch (_) { }
    };
    if (signal) signal.addEventListener('abort', cancelOnAbort, { once: true });
    try {
      while (true) {
        if (signal && signal.aborted) fail('snapshot download cancelled', 'ABORTED');
        const result = await reader.read();
        if (signal && signal.aborted) fail('snapshot download cancelled', 'ABORTED');
        if (result.done) break;
        const chunk = result.value instanceof Uint8Array ? result.value : new Uint8Array(result.value);
        if (chunk.byteLength === 0) continue;
        length += chunk.byteLength;
        if (length > maxBytes) fail(label + ' exceeds the ' + formatByteLimit(maxBytes) + ' limit', sizeCode);
        if (downloaded) {
          checkDownloadSize(downloaded, chunk.byteLength);
          downloaded.value += chunk.byteLength;
        }
        chunks.push(chunk.slice());
      }
    } catch (error) {
      try { Promise.resolve(reader.cancel(error)).catch(() => {}); } catch (_) { }
      if (aborted || (signal && signal.aborted)) fail('snapshot download cancelled', 'ABORTED');
      throw error;
    } finally {
      if (signal) signal.removeEventListener('abort', cancelOnAbort);
      try { reader.releaseLock(); } catch (_) { }
    }
    const bytes = new Uint8Array(length);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return bytes;
  }

  function formatByteLimit(bytes) {
    if (bytes % (1024 * 1024) === 0) return (bytes / (1024 * 1024)) + ' MiB';
    if (bytes % 1024 === 0) return (bytes / 1024) + ' KiB';
    return bytes + ' byte';
  }

  async function fetchJsonBytes(fetchImpl, url, label, maxBytes, downloaded, signal, options = {}) {
    if (typeof fetchImpl !== 'function') fail('fetchImpl must be a function');
    if (signal && signal.aborted) fail('snapshot request was aborted', 'ABORTED');
    let response;
    try {
      response = await fetchImpl(url.href, {
        method: 'GET',
        mode: 'cors',
        cache: options.cache || 'no-cache',
        credentials: 'omit',
        redirect: 'error',
        signal
      });
    } catch (error) {
      if (signal && signal.aborted) fail('snapshot request was aborted', 'ABORTED');
      fail(label + ' request failed: ' + error.message);
    }
    if (options.allow404 && response && response.status === 404 && response.redirected === false && response.url === url.href) return null;
    assertJsonResponse(response, url, label, options.binary);
    return readBounded(response, label, maxBytes, downloaded, signal, options.sizeCode);
  }

  // Transport parts. The part size is read from each manifest instead of being fixed: the Web
  // currently publishes 512 KiB parts, and the earlier 20 MiB shards remain readable.
  const MAX_PART_BYTES = 20 * 1024 * 1024;
  // Bounds the request count per logical file: 32 MiB in 512 KiB parts is 64 requests.
  const MAX_PARTS = 512;
  const partSuffix = index => '.part-' + String(index).padStart(4, '0') + '.bin';

  // Fetches every part with bounded concurrency and returns the parts joined in order.
  // Callers verify the joined bytes against the logical size and SHA-256.
  async function fetchParts(fetchImpl, parts, totalBytes, label, downloaded, signal, options = {}) {
    const result = new Uint8Array(totalBytes);
    let next = 0;
    let missing = false;
    async function worker() {
      while (next < parts.length && !missing) {
        const part = parts[next++];
        const { cryptoApi, ...fetchOptions } = options;
        const bytes = await fetchJsonBytes(fetchImpl, part.url, label + ' part ' + part.index, part.sizeBytes, downloaded, signal,
          { ...fetchOptions, binary: part.binary !== false });
        if (bytes === null) { missing = true; return; }
        if (bytes.length !== part.sizeBytes) fail(label + ' part ' + part.index + ' size mismatch', options.sizeCode);
        if (part.sha256 && await sha256(bytes, cryptoApi) !== part.sha256) fail(label + ' part size or SHA-256 mismatch');
        result.set(bytes, part.offset);
      }
    }
    await Promise.all(Array.from({ length: Math.min(SHARD_CONCURRENCY, parts.length) }, worker));
    return missing ? null : result;
  }

  function validateManifest(m, version, category) {
    const keys = (value, expected) => isObject(value)
      && Object.keys(value).sort().join(',') === expected.split(',').sort().join(',');
    const integer = value => Number.isSafeInteger(value) && value >= 0;
    if (!keys(m, 'transportSchemaVersion,representation,gameVersion,category,totalBytes,totalSha256,parts')
      || m.transportSchemaVersion !== '1.0.0' || m.gameVersion !== version || m.category !== category
      || !['single', 'raw-byte-shards'].includes(m.representation) || !integer(m.totalBytes)
      || m.totalBytes > LIMITS.fileBytes || !isSha256(m.totalSha256) || !Array.isArray(m.parts)
      || m.parts.length < 1 || m.parts.length > MAX_PARTS) fail(category + ' manifest is invalid');
    const sharded = m.representation === 'raw-byte-shards';
    // Every non-final shard has the size of the first one; the final shard holds the remainder.
    const partBytes = isObject(m.parts[0]) ? m.parts[0].sizeBytes : undefined;
    if (!sharded && (m.parts.length !== 1 || m.totalBytes > MAX_PART_BYTES)) fail(category + ' manifest is invalid');
    if (sharded && (!Number.isSafeInteger(partBytes) || partBytes < 1 || partBytes > MAX_PART_BYTES
      || m.totalBytes <= partBytes || m.parts.length !== Math.ceil(m.totalBytes / partBytes))) fail(category + ' manifest is invalid');
    let offset = 0;
    for (let i = 0; i < m.parts.length; i++) {
      const part = m.parts[i];
      const expectedPath = sharded ? category + partSuffix(i + 1) : category + '.json';
      if (!keys(part, 'index,path,offset,sizeBytes,sha256') || part.index !== i + 1
        || part.path !== expectedPath || part.offset !== offset || !integer(part.sizeBytes) || !isSha256(part.sha256)
        || (sharded && (part.sizeBytes === 0 || part.sizeBytes > partBytes
          || (i < m.parts.length - 1 && part.sizeBytes !== partBytes)))) fail(category + ' manifest part is invalid');
      offset += part.sizeBytes;
    }
    if (offset !== m.totalBytes) fail(category + ' manifest total size is invalid');
    return m;
  }
  async function downloadCategory(fetchImpl, current, category, downloaded, signal, cryptoApi) {
    const base = '/source-data/' + current.gameVersion + '/' + category;
    const manifestBytes = await fetchJsonBytes(fetchImpl, fixedUrl(base + '.manifest.json'), category + ' manifest', LIMITS.currentBytes, downloaded, signal, { allow404: true });
    if (manifestBytes === null) return fetchJsonBytes(fetchImpl, fixedUrl(base + '.json'), category, LIMITS.fileBytes, downloaded, signal);
    const m = validateManifest(decodeJson(manifestBytes, category + ' manifest'), current.gameVersion, category);
    checkDownloadSize(downloaded, m.totalBytes);
    const sharded = m.representation === 'raw-byte-shards';
    const parts = m.parts.map(part => ({ ...part, binary: sharded,
      url: fixedUrl(base + (sharded ? partSuffix(part.index) : '.json')) }));
    const result = await fetchParts(fetchImpl, parts, m.totalBytes, category, downloaded, signal, { cryptoApi });
    if (await sha256(result, cryptoApi) !== m.totalSha256) fail(category + ' total SHA-256 mismatch');
    return result;
  }

  // A /data/ manifest row with partBytes is published as <path without .json>.part-NNNN.bin
  // raw-byte parts. The row's sizeBytes and sha256 still describe the joined logical file.
  function releaseRowParts(row, label) {
    if (!Object.hasOwn(row, 'partBytes')) return null;
    const { partBytes, sizeBytes, path } = row;
    if (!Number.isSafeInteger(partBytes) || partBytes < 1 || partBytes > MAX_PART_BYTES || !Number.isSafeInteger(sizeBytes)
      || sizeBytes <= partBytes || Math.ceil(sizeBytes / partBytes) > MAX_PARTS
      || typeof path !== 'string' || !path.endsWith('.json')) fail(label + ' manifest partBytes is invalid');
    const base = path.slice(0, -'.json'.length);
    return Array.from({ length: Math.ceil(sizeBytes / partBytes) }, (_, i) => ({
      index: i + 1, path: base + partSuffix(i + 1), offset: i * partBytes, sizeBytes: Math.min(partBytes, sizeBytes - i * partBytes)
    }));
  }
  // Returns the logical bytes of one /data/ row (joined when the row has parts), or null on 404 when allowed.
  async function fetchReleaseRowBytes(fetchImpl, base, row, label, downloaded, signal, options = {}) {
    const parts = releaseRowParts(row, label);
    if (!parts) return fetchJsonBytes(fetchImpl, fixedUrl(base + row.path), label, row.sizeBytes, downloaded, signal, options);
    return fetchParts(fetchImpl, parts.map(part => ({ ...part, url: fixedUrl(base + part.path) })), row.sizeBytes, label,
      downloaded, signal, options);
  }

  function selectWebRelease(version, gameVersion) {
    const isGameVersion = value => typeof value === 'string' && GAME_VERSION.test(value);
    if (!isObject(version) || version.schema_version !== 3 || !isGameVersion(version.game_version)
      || !isSha256(version.data_revision) || !Array.isArray(version.game_releases)
      || !version.game_releases.every(row => isObject(row) && isGameVersion(row.game_version))) {
      fail('Web version.json is invalid');
    }
    const releases = version.game_releases.filter(row => row.game_version === gameVersion);
    if (releases.length === 0) fail('Web release pointer is missing for game version ' + gameVersion);
    if (releases.length !== 1) fail('Web release pointer is ambiguous for game version ' + gameVersion);
    const pointer = releases[0];
    if (!isSha256(pointer.data_revision) || !isSha256(pointer.manifest_sha256)) fail('Web release pointer hashes are invalid');
    const path = typeof pointer.manifest_path === 'string' && /^\/data\/([0-9a-f]{64})\/manifest\.json$/.exec(pointer.manifest_path);
    if (!path || path[1] !== pointer.data_revision) fail('Web manifest path is invalid');
    return pointer;
  }

  function checkRetainedSize(bytes) {
    if (bytes > LIMITS.snapshotBytes) fail('snapshot exceeds the 64 MiB total byte limit');
  }

  function encodeCategoryDocument(document, category, retained) {
    const encoder = new TextEncoder();
    const pretty = category === 'skills';
    const chunks = [];
    let pending = '';
    let length = 0;

    function checkSize(size) {
      if (size > LIMITS.fileBytes) fail(category + ' exceeds the 32 MiB limit');
      checkRetainedSize(retained + size);
    }

    function flush() {
      const bytes = encoder.encode(pending);
      checkSize(length + bytes.length);
      length += bytes.length;
      chunks.push(bytes);
      pending = '';
    }

    function append(text) {
      // A complete JSON token uses at least one UTF-8 byte per UTF-16 code unit.
      checkSize(length + pending.length + text.length);
      pending += text;
      if (pending.length >= 16 * 1024) flush();
    }

    function write(value, indent) {
      const array = Array.isArray(value);
      if (!array && !isObject(value)) {
        append(JSON.stringify(value));
        return;
      }
      const keys = array ? null : Object.keys(value);
      const count = array ? value.length : keys.length;
      const childIndent = pretty ? indent + '  ' : '';
      append(array ? '[' : '{');
      for (let i = 0; i < count; i++) {
        if (i > 0) append(',');
        if (pretty) append('\n' + childIndent);
        if (!array) append(JSON.stringify(keys[i]) + (pretty ? ': ' : ':'));
        write(value[array ? i : keys[i]], childIndent);
      }
      if (pretty && count > 0) append('\n' + indent);
      append(array ? ']' : '}');
    }

    // Preserve the existing skill bytes and emit weapons in the compact Source-Data format.
    write(document, '');
    append('\n');
    flush();
    const result = new Uint8Array(length);
    let offset = 0;
    for (const chunk of chunks) {
      result.set(chunk, offset);
      offset += chunk.length;
    }
    return result;
  }

  async function downloadWebRelease(fetchImpl, current, downloaded, signal, cryptoApi) {
    const versionBytes = await fetchJsonBytes(fetchImpl, fixedUrl('/version.json'), 'Web version.json', LIMITS.currentBytes, downloaded, signal);
    const pointer = selectWebRelease(decodeJson(versionBytes, 'Web version.json'), current.gameVersion);
    const manifestBytes = await fetchJsonBytes(fetchImpl, fixedUrl(pointer.manifest_path), 'Web manifest', WEB_MANIFEST_BYTES, downloaded, signal);
    if (await sha256(manifestBytes, cryptoApi) !== pointer.manifest_sha256) fail('Web manifest SHA-256 mismatch');
    const manifest = decodeJson(manifestBytes, 'Web manifest');
    if (!isObject(manifest) || manifest.schemaVersion !== '3.1.0') fail('Web manifest schemaVersion must be 3.1.0');
    if (manifest.gameVersion !== current.gameVersion) fail('Web manifest gameVersion mismatch');
    const { dataRevision, ...manifestFields } = manifest;
    if (dataRevision !== pointer.data_revision) fail('Web manifest dataRevision mismatch');
    const encode = doc => new TextEncoder().encode(JSON.stringify(doc, null, 2) + '\n');
    if (await sha256(encode(manifestFields), cryptoApi) !== dataRevision) fail('Web manifest dataRevision hash mismatch');
    if (!isObject(manifest.source) || !Array.isArray(manifest.files)
      || !manifest.files.every(row => isObject(row) && typeof row.kind === 'string')) fail('Web manifest files or source are invalid');

    const base = '/data/' + dataRevision + '/';
    async function downloadFile(row, label, maxBytes = LIMITS.fileBytes) {
      if (!Number.isSafeInteger(row.sizeBytes) || row.sizeBytes < 1 || row.sizeBytes > maxBytes
        || !isSha256(row.sha256)) fail(label + ' manifest size or SHA-256 is invalid');
      const bytes = await fetchReleaseRowBytes(fetchImpl, base, row, label, downloaded, signal, { cryptoApi });
      if (bytes.length !== row.sizeBytes) fail(label + ' size mismatch');
      if (await sha256(bytes, cryptoApi) !== row.sha256) fail(label + ' SHA-256 mismatch');
      return decodeJson(bytes, label);
    }
    return { manifest, downloadFile };
  }

  async function downloadSkillShards({ manifest, downloadFile }, current, retained) {
    const indexes = manifest.files.filter(row => row.kind === 'skills-index');
    if (indexes.length !== 1 || indexes[0].path !== SKILLS_INDEX_PATH) {
      fail('skills manifest must contain exactly one skills-index row at ' + SKILLS_INDEX_PATH);
    }
    const index = await downloadFile(indexes[0], 'skills index');
    if (!isObject(index) || index.gameVersion !== current.gameVersion || index.category !== 'skills-index'
      || !Array.isArray(index.items)) fail('skills index identity or items are invalid');
    if (index.items.length === 0) fail('skills index must contain at least one item');
    const ids = new Set();
    const paths = new Set();
    for (const entry of index.items) {
      if (!isObject(entry) || typeof entry.id !== 'string' || entry.id.length === 0) fail('skills index has an invalid id');
      if (ids.has(entry.id)) fail('skills index has a duplicate id');
      if (typeof entry.path !== 'string' || !SKILL_PATH.test(entry.path)) fail('skills index has an invalid shard path');
      if (paths.has(entry.path)) fail('skills index has a duplicate path');
      ids.add(entry.id);
      paths.add(entry.path);
    }
    const shardRows = new Map();
    for (const row of manifest.files) {
      if (row.kind !== 'skill') continue;
      if (!paths.has(row.path) || shardRows.has(row.path)) fail('skills manifest skill rows do not match the skills index');
      shardRows.set(row.path, row);
    }
    if (shardRows.size !== paths.size) fail('skills manifest skill rows do not match the skills index');

    const items = new Array(index.items.length);
    let next = 0;
    let topLevelFields;
    async function downloadShards() {
      while (next < items.length) {
        const position = next++;
        const { id, path } = index.items[position];
        const label = 'skill shard ' + path;
        const shard = await downloadFile(shardRows.get(path), label);
        if (!isObject(shard) || !Array.isArray(shard.items) || shard.items.length !== 1 || !isObject(shard.items[0])) {
          fail(label + ' must contain exactly one item');
        }
        const { items: [item], ...fields } = shard;
        if (item.id !== id) fail(label + ' item id mismatch');
        if (fields.category !== 'skills' || !sameIdentity(fields, current)) fail(label + ' identity mismatch with current');
        // The Source-Data contract allows only string metadata alongside items.
        if (topLevelFields && (Object.keys(fields).length !== Object.keys(topLevelFields).length
          || Object.entries(fields).some(([key, value]) => !Object.hasOwn(topLevelFields, key) || topLevelFields[key] !== value))) {
          fail(label + ' top-level fields mismatch');
        }
        contract.validateCategoryDocument(shard, { category: 'skills', current });
        if (!topLevelFields || position === 0) topLevelFields = fields;
        items[position] = item;
      }
    }
    await Promise.all(Array.from({ length: Math.min(SHARD_CONCURRENCY, items.length) }, downloadShards));
    return encodeCategoryDocument({ ...topLevelFields, items }, 'skills', retained);
  }

  function readWeaponRows(manifest) {
    let indexRow;
    let hasLegacyClassification = false;
    const rows = new Map();
    for (const row of manifest.files) {
      const { kind, path, dependencies } = row;
      const noDependencies = Array.isArray(dependencies) && dependencies.length === 0;
      if (kind === 'weapons-index' && path === WEAPONS_INDEX_PATH && noDependencies && !indexRow) {
        indexRow = row;
      } else if (kind === 'weapon-family' && typeof path === 'string' && WEAPON_SHARD_PATH.test(path)
          && noDependencies && !rows.has(path)) {
        rows.set(path, row);
      } else if (kind === 'weapon-families' && path === LEGACY_WEAPON_FAMILIES_PATH && noDependencies && !hasLegacyClassification) {
        hasLegacyClassification = true;
      } else if (WEAPON_DOMAIN_KINDS.has(kind) || (typeof path === 'string' && WEAPON_DOMAIN_PATH.test(path))) {
        fail('weapon manifest has an invalid or duplicate domain descriptor: ' + path);
      }
    }
    if (!indexRow) fail('weapon manifest must contain one weapons-index row');
    return { indexRow, rows, hasLegacyClassification };
  }

  async function readWeaponIndex(release, current, cryptoApi) {
    const { indexRow, rows, hasLegacyClassification } = readWeaponRows(release.manifest);
    const index = await release.downloadFile(indexRow, 'weapons index', WEB_WEAPON_FILE_BYTES);
    if (!isObject(index) || index.category !== 'weapons-index' || index.gameVersion !== current.gameVersion
      || !Array.isArray(index.items)) fail('weapons index identity or layout is invalid');
    const legacy = !Object.hasOwn(index, 'schemaVersion') && !Object.hasOwn(index, 'families');
    if (!legacy && (index.schemaVersion !== '1.0.0' || !isObject(index.families) || hasLegacyClassification || !index.items.length)) {
      fail('weapons index identity or layout is invalid');
    }

    const ids = new Set();
    const models = new Map();
    const byPath = new Map();
    const groupPaths = new Map();
    for (const [position, entry] of index.items.entries()) {
      if (!isObject(entry) || typeof entry.id !== 'string' || !entry.id.startsWith('darktide:weapon:')
        || typeof entry.family !== 'string' || !entry.family || typeof entry.mark !== 'string' || !entry.mark
        || !isObject(entry.name)) fail('weapons index has an invalid mark descriptor');
      const { id, family, mark, seriesId, path } = entry;
      if (ids.has(id)) fail('weapons index has a duplicate id: ' + id);
      ids.add(id);
      if (!rows.has(path)) fail('weapons index has an invalid or missing shard path: ' + path);
      const group = legacy ? family : family.replace(/_p\d+$/, '');
      if (legacy ? Object.hasOwn(entry, 'seriesId') : !group || seriesId !== group) fail('weapons index identity or layout is invalid');

      if (!models.has(family)) models.set(family, new Set());
      const marks = models.get(family);
      if (marks.has(mark)) fail('weapons index has a duplicate model mark: ' + family + '/' + mark);
      marks.add(mark);

      if (groupPaths.has(group) && groupPaths.get(group) !== path) {
        fail('weapons index has multiple shard paths for ' + group);
      }
      if (!byPath.has(path)) {
        groupPaths.set(group, path);
        byPath.set(path, { row: rows.get(path), group, entries: new Map() });
      }
      const shard = byPath.get(path);
      if (shard.group !== group) fail('weapons index shares a path between weapon groups: ' + path);
      shard.entries.set(id, { entry, position });
    }
    if (byPath.size !== rows.size) fail('weapons index has an unreferenced shard');
    if (!legacy && Object.keys(index.families).some(family => !models.has(family))) {
      fail('weapons index has classification for an unknown model');
    }
    const encoder = new TextEncoder();
    for (const [group, path] of groupPaths) {
      const prefix = group.replace(/[^A-Za-z0-9._-]/gu, '_').slice(0, 40);
      const suffix = (await sha256(encoder.encode(group), cryptoApi)).slice(0, 16);
      if (path !== 'domains/weapons/' + prefix + '-' + suffix + '.json') fail('weapons index has a non-canonical shard path: ' + path);
    }
    return { legacy, shards: [...byPath.values()], itemCount: index.items.length };
  }

  async function downloadWeaponSeries(release, current, retained, cryptoApi, downloadLegacy) {
    const { legacy, shards, itemCount } = await readWeaponIndex(release, current, cryptoApi);
    if (legacy) return downloadLegacy();

    const items = new Array(itemCount);
    let firstDocument;
    let next = 0;
    async function downloadShards() {
      while (next < shards.length) {
        const position = next++;
        const { row, group, entries } = shards[position];
        const label = 'weapon series ' + row.path;
        const shard = await release.downloadFile(row, label, WEB_WEAPON_FILE_BYTES);
        if (!isObject(shard) || shard.seriesId !== group || !Array.isArray(shard.items) || shard.items.length !== entries.size) {
          fail(label + ' mark coverage mismatch');
        }
        const { seriesId, ...document } = shard;
        contract.validateCategoryDocument(document, { category: 'weapons', current });
        for (const item of document.items) {
          const indexed = entries.get(item.id);
          if (!indexed) fail(label + ' mark coverage mismatch');
          const { entry, position: itemPosition } = indexed;
          if (item.values.family !== entry.family || item.values.mark !== entry.mark
              || Object.keys(entry.name).length !== Object.keys(item.name).length
              || Object.entries(item.name).some(([key, value]) => !Object.hasOwn(entry.name, key) || entry.name[key] !== value)) {
            fail(label + ' mark mismatch: ' + item.id);
          }
          items[itemPosition] = item;
        }
        if (position === 0) firstDocument = document;
      }
    }
    await Promise.all(Array.from({ length: Math.min(SHARD_CONCURRENCY, shards.length) }, downloadShards));
    return encodeCategoryDocument({ ...firstDocument, items }, 'weapons', retained);
  }

  function withDeadline(externalSignal, operation, timeoutMs = LIMITS.timeoutMs) {
    if (externalSignal !== undefined && (!externalSignal || typeof externalSignal.addEventListener !== 'function'
      || typeof externalSignal.aborted !== 'boolean')) fail('signal must be an AbortSignal');
    const controller = new AbortController();
    let rejectAbort;
    const aborted = new Promise((_, reject) => { rejectAbort = reject; });
    const abort = (message, code) => {
      const error = new Error(message);
      error.code = code;
      controller.abort(error);
      rejectAbort(error);
    };
    const onExternalAbort = () => abort('snapshot download cancelled', 'ABORTED');
    if (externalSignal && externalSignal.aborted) onExternalAbort();
    else if (externalSignal) externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    const timer = setTimeout(() => abort('snapshot download timed out', 'TIMEOUT'), timeoutMs);
    const work = Promise.resolve().then(() => operation(controller.signal));
    return Promise.race([work, aborted]).catch(error => {
      controller.abort(error);
      throw error;
    }).finally(() => {
      clearTimeout(timer);
      if (externalSignal) externalSignal.removeEventListener('abort', onExternalAbort);
    });
  }

  function sameIdentity(a, b) {
    return !!a && !!b && contract.IDENTITY_KEYS.every(k => typeof a[k] === 'string' && a[k] === b[k]);
  }
  function readCurrent(currentBytes) {
    const bytes = asBytes(currentBytes, 'current');
    if (bytes.byteLength > LIMITS.currentBytes) fail('current exceeds 64 KiB');
    const current = decodeJson(bytes, 'current'); contract.validateCurrent(current); return current;
  }
  async function inspectRaw({ currentBytes, files, cryptoApi }) {
    // Copy before awaiting crypto so caller mutations cannot alter the verified snapshot.
    const currentSource = asBytes(currentBytes, 'current');
    if (currentSource.byteLength > LIMITS.currentBytes) fail('current exceeds 64 KiB');
    if (!files || typeof files !== 'object' || Array.isArray(files)
      || Object.keys(files).sort().join(',') !== [...CATEGORIES].sort().join(',')) fail('exactly four category files are required');
    const sources = Object.fromEntries(CATEGORIES.map(k => [k, asBytes(files[k], k)]));
    let total = currentSource.byteLength;
    for (const k of CATEGORIES) {
      if (sources[k].byteLength > LIMITS.fileBytes) fail(k + ' exceeds 32 MiB');
      total += sources[k].byteLength;
    }
    if (total > LIMITS.snapshotBytes) fail('snapshot exceeds 64 MiB');
    const currentRaw = currentSource.slice();
    const copied = Object.fromEntries(CATEGORIES.map(k => [k, sources[k].slice()]));
    const current = readCurrent(currentRaw);
    const documents = Object.fromEntries(CATEGORIES.map(k => [k, decodeJson(copied[k], k)]));
    const validated = contract.validateSnapshot({ current, documents });
    // Fixed order and length framing avoid ambiguous concatenation; this is local corruption detection only.
    const combined = new Uint8Array(total + 5 * 4); const view = new DataView(combined.buffer); let offset = 0;
    for (const bytes of [currentRaw, ...CATEGORIES.map(k => copied[k])]) {
      view.setUint32(offset, bytes.length); offset += 4; combined.set(bytes, offset); offset += bytes.length;
    }
    const digest = await sha256(combined, cryptoApi);
    return Object.freeze({ ...validated, currentBytes: currentRaw, files: Object.freeze(copied), digest });
  }
  // Only descriptors created here may authorize a file read. The private copy cannot be mutated by callers.
  const verifiedReleases = new WeakMap();
  function freezeRelease(value) {
    if (value && typeof value === 'object') {
      for (const child of Object.values(value)) freezeRelease(child);
      Object.freeze(value);
    }
    return value;
  }
  function safeDomainPath(path) {
    return typeof path === 'string' && /^domains\/(?:[A-Za-z0-9_-][A-Za-z0-9._-]*\/)*[A-Za-z0-9_-][A-Za-z0-9._-]*\.json$/.test(path)
      && !path.split('/').some(segment => segment === '.' || segment === '..');
  }
  async function fetchRelease({ fetchImpl = globalThis.fetch, signal, gameVersion, cryptoApi = globalThis.crypto } = {}) {
    return withDeadline(signal, async internalSignal => {
      const versionBytes = await fetchJsonBytes(fetchImpl, fixedUrl('/version.json'), 'Web version.json', LIMITS.currentBytes, null, internalSignal);
      const version = decodeJson(versionBytes, 'Web version.json');
      const selectedVersion = gameVersion === undefined ? version?.game_version : gameVersion;
      const pointer = selectWebRelease(version, selectedVersion);
      if (selectedVersion === version.game_version && pointer.data_revision !== version.data_revision) fail('Web current revision mismatch');
      const bytes = await fetchJsonBytes(fetchImpl, fixedUrl(pointer.manifest_path), 'Web manifest', WEB_MANIFEST_BYTES, null, internalSignal, { cache: 'default' });
      if (await sha256(bytes, cryptoApi) !== pointer.manifest_sha256) fail('Web manifest SHA-256 mismatch');
      const manifest = decodeJson(bytes, 'Web manifest');
      return restoreRelease({ manifest, dataRevision: pointer.data_revision, gameVersion: selectedVersion, cryptoApi });
    }, CURRENT_TIMEOUT_MS);
  }
  async function restoreRelease({ manifest: input, dataRevision: expectedRevision, gameVersion, cryptoApi = globalThis.crypto } = {}) {
    const manifest = structuredClone(input);
      if (!isObject(manifest) || manifest.schemaVersion !== '3.1.0') fail('Web manifest schemaVersion must be 3.1.0');
      if ((gameVersion !== undefined && manifest.gameVersion !== gameVersion) || manifest.dataRevision !== expectedRevision) fail('Web manifest identity mismatch');
      const { dataRevision, ...fields } = manifest;
      if (await sha256(new TextEncoder().encode(JSON.stringify(fields, null, 2) + '\n'), cryptoApi) !== dataRevision) fail('Web manifest dataRevision hash mismatch');
      const source = manifest.source;
      if (!isObject(source) || source.repository !== 'SyuanTsai/DarkTide-Source-Data'
        || typeof source.commit !== 'string' || !/^[a-f0-9]{40}$/.test(source.commit)
        || typeof source.dataSchemaVersion !== 'string' || !source.dataSchemaVersion
        || typeof source.textBatch !== 'string' || !source.textBatch || !Array.isArray(manifest.files)) fail('Web manifest source or files are invalid');
      const rows = new Map();
      for (const row of manifest.files) {
        if (!isObject(row) || typeof row.kind !== 'string' || !safeDomainPath(row.path)
          || !Number.isSafeInteger(row.sizeBytes) || row.sizeBytes < 1 || row.sizeBytes > WEB_WEAPON_FILE_BYTES
          || !isSha256(row.sha256)) fail('Web manifest file path, size or SHA-256 is invalid');
        if (rows.has(row.path)) fail('Web manifest has duplicate path');
        releaseRowParts(row, 'Web manifest file');
        rows.set(row.path, { path: row.path, sizeBytes: row.sizeBytes, sha256: row.sha256,
          ...(Object.hasOwn(row, 'partBytes') ? { partBytes: row.partBytes } : {}) });
      }
      for (let i = 1; i < manifest.files.length; i++) {
        if (manifest.files[i - 1].path > manifest.files[i].path) fail('Web manifest file path order is invalid');
      }
      const release = Object.freeze({ manifest: freezeRelease(manifest) });
      verifiedReleases.set(release, { dataRevision, rows });
      return release;
  }
  async function fetchReleaseFile({ release, path, fetchImpl = globalThis.fetch, signal, cryptoApi = globalThis.crypto } = {}) {
    const verified = release && verifiedReleases.get(release);
    if (!verified) fail('release must be verified by this loader');
    if (!safeDomainPath(path) || !verified.rows.has(path)) fail('release file path is invalid or undeclared');
    const row = verified.rows.get(path);
    return withDeadline(signal, async internalSignal => {
      const bytes = await fetchReleaseRowBytes(fetchImpl, '/data/' + verified.dataRevision + '/', row, 'Web release file', null, internalSignal, { cache: 'default', allow404: true, sizeCode: 'RELEASE_FILE_SIZE_MISMATCH', cryptoApi });
      if (bytes === null) fail('Web release file HTTP status is not 200: 404', 'RELEASE_FILE_NOT_FOUND');
      return verifyReleaseFile({ release, path, bytes, cryptoApi });
    }, CURRENT_TIMEOUT_MS);
  }
  async function verifyReleaseFile({ release, path, bytes: input, cryptoApi = globalThis.crypto } = {}) {
    const verified = release && verifiedReleases.get(release);
    if (!verified) fail('release must be verified by this loader');
    if (!safeDomainPath(path) || !verified.rows.has(path)) fail('release file path is invalid or undeclared');
    const row = verified.rows.get(path);
    const bytes = asBytes(input, 'release file').slice();
    if (bytes.length !== row.sizeBytes) fail('Web release file size mismatch', 'RELEASE_FILE_SIZE_MISMATCH');
    if (await sha256(bytes, cryptoApi) !== row.sha256) fail('Web release file SHA-256 mismatch', 'RELEASE_FILE_HASH_MISMATCH');
    let document;
    try { document = decodeJson(bytes, 'Web release file'); }
    catch (error) { fail(error.message, 'RELEASE_FILE_JSON_INVALID'); }
    return { bytes, document };
  }
  async function fetchCurrent({ fetchImpl = globalThis.fetch, signal } = {}) {
    return withDeadline(signal, async internalSignal => {
      const currentBytes = await fetchJsonBytes(fetchImpl, fixedUrl('/source-data/current.json'), 'current', LIMITS.currentBytes, null, internalSignal);
      return { currentBytes, current: readCurrent(currentBytes) };
    }, CURRENT_TIMEOUT_MS);
  }
  async function downloadSnapshot({ fetchImpl = globalThis.fetch, currentBytes, signal, cryptoApi = globalThis.crypto } = {}) {
    const currentSource = asBytes(currentBytes, 'current');
    if (currentSource.byteLength > LIMITS.currentBytes) fail('current exceeds 64 KiB');
    const copiedCurrent = currentSource.slice(); const current = readCurrent(copiedCurrent);
    return withDeadline(signal, async internalSignal => {
      const downloaded = { value: 0, limit: LIMITS.downloadBytes };
      let retained = copiedCurrent.byteLength;
      const release = await downloadWebRelease(fetchImpl, current, downloaded, internalSignal, cryptoApi);
      const files = {};
      for (const category of CATEGORIES) {
        const downloadRaw = () => downloadCategory(fetchImpl, current, category, downloaded, internalSignal, cryptoApi);
        let bytes;
        if (category === 'skills') bytes = await downloadSkillShards(release, current, retained);
        else if (category === 'weapons') bytes = await downloadWeaponSeries(release, current, retained, cryptoApi, downloadRaw);
        else bytes = await downloadRaw();
        retained += bytes.byteLength;
        checkRetainedSize(retained);
        files[category] = bytes;
      }
      return inspectRaw({ currentBytes: copiedCurrent, files, cryptoApi });
    });
  }
  async function verifyStoredSnapshot({ currentBytes, files, cryptoApi = globalThis.crypto } = {}) {
    return inspectRaw({ currentBytes, files, cryptoApi });
  }
  return Object.freeze({ ORIGIN, CURRENT_URL, CATEGORIES, LIMITS, fetchCurrent, fetchRelease, restoreRelease, fetchReleaseFile, verifyReleaseFile, downloadSnapshot, verifyStoredSnapshot, sameIdentity });
});
