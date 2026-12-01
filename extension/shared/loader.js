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
    // Allow 32 MiB beyond the retained budget for repeated skill data and transport metadata.
    downloadBytes: 96 * 1024 * 1024,
    // A snapshot can include about 620 skill requests, with up to eight running at once.
    timeoutMs: 90000
  });
  const CURRENT_TIMEOUT_MS = 30000;
  const SKILLS_MANIFEST_BYTES = 512 * 1024; // Must match the Web MAX_SOURCE_MANIFEST_BYTES.
  const SKILL_CONCURRENCY = 8;
  const SKILLS_INDEX_PATH = 'domains/skills-index.json';
  const SKILL_PATH = /^domains\/skills\/[A-Za-z0-9._-]+\.json$/;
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

  async function readBounded(response, label, maxBytes, downloaded, signal) {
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
        if (length > maxBytes) fail(label + ' exceeds the ' + formatByteLimit(maxBytes) + ' limit');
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
        cache: 'no-cache',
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
    return readBounded(response, label, maxBytes, downloaded, signal);
  }

  const PART_BYTES = 20 * 1024 * 1024;
  const MAX_PARTS = Math.ceil(LIMITS.fileBytes / PART_BYTES);
  function validateManifest(m, version, category) {
    const keys = (value, expected) => isObject(value)
      && Object.keys(value).sort().join(',') === expected.split(',').sort().join(',');
    const integer = value => Number.isSafeInteger(value) && value >= 0;
    if (!keys(m, 'transportSchemaVersion,representation,gameVersion,category,totalBytes,totalSha256,parts')
      || m.transportSchemaVersion !== '1.0.0' || m.gameVersion !== version || m.category !== category
      || !['single', 'raw-byte-shards'].includes(m.representation) || !integer(m.totalBytes)
      || m.totalBytes > LIMITS.fileBytes || !isSha256(m.totalSha256) || !Array.isArray(m.parts)
      || m.parts.length < 1 || m.parts.length > MAX_PARTS
      || (m.representation === 'single' && (m.parts.length !== 1 || m.totalBytes > PART_BYTES))
      || (m.representation === 'raw-byte-shards' && m.totalBytes <= PART_BYTES)) fail(category + ' manifest is invalid');
    let offset = 0;
    for (let i = 0; i < m.parts.length; i++) {
      const part = m.parts[i];
      const expectedPath = m.representation === 'single' ? category + '.json'
        : category + '.part-' + String(i + 1).padStart(4, '0') + '.bin';
      if (!keys(part, 'index,path,offset,sizeBytes,sha256') || part.index !== i + 1
        || part.path !== expectedPath || part.offset !== offset || !integer(part.sizeBytes) || !isSha256(part.sha256)
        || (m.representation === 'raw-byte-shards' && (part.sizeBytes === 0 || part.sizeBytes > PART_BYTES
          || (i < m.parts.length - 1 && part.sizeBytes !== PART_BYTES)))) fail(category + ' manifest part is invalid');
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
    const result = new Uint8Array(m.totalBytes);
    for (const part of m.parts) {
      const suffix = m.representation === 'single' ? '.json' : '.part-' + String(part.index).padStart(4, '0') + '.bin';
      const bytes = await fetchJsonBytes(fetchImpl, fixedUrl(base + suffix), category + ' part', part.sizeBytes, downloaded, signal, { binary: m.representation !== 'single' });
      if (bytes.length !== part.sizeBytes || await sha256(bytes, cryptoApi) !== part.sha256) fail(category + ' part size or SHA-256 mismatch');
      result.set(bytes, part.offset);
    }
    if (await sha256(result, cryptoApi) !== m.totalSha256) fail(category + ' total SHA-256 mismatch');
    return result;
  }

  function selectSkillsRelease(version, gameVersion) {
    const isGameVersion = value => typeof value === 'string' && GAME_VERSION.test(value);
    if (!isObject(version) || version.schema_version !== 3 || !isGameVersion(version.game_version)
      || !isSha256(version.data_revision) || !Array.isArray(version.game_releases)
      || !version.game_releases.every(row => isObject(row) && isGameVersion(row.game_version))) {
      fail('skills version.json is invalid');
    }
    const releases = version.game_releases.filter(row => row.game_version === gameVersion);
    if (releases.length === 0) fail('skills release pointer is missing for game version ' + gameVersion);
    if (releases.length !== 1) fail('skills release pointer is ambiguous for game version ' + gameVersion);
    const pointer = releases[0];
    if (!isSha256(pointer.data_revision) || !isSha256(pointer.manifest_sha256)) fail('skills release pointer hashes are invalid');
    const path = typeof pointer.manifest_path === 'string' && /^\/data\/([0-9a-f]{64})\/manifest\.json$/.exec(pointer.manifest_path);
    if (!path || path[1] !== pointer.data_revision) fail('skills manifest path is invalid');
    return pointer;
  }

  function checkRetainedSize(bytes) {
    if (bytes > LIMITS.snapshotBytes) fail('snapshot exceeds the 64 MiB total byte limit');
  }

  function encodeSkillsDocument(document, retained) {
    const encoder = new TextEncoder();
    const chunks = [];
    let pending = '';
    let length = 0;

    function checkSize(size) {
      if (size > LIMITS.fileBytes) fail('skills exceeds the 32 MiB limit');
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
      const childIndent = indent + '  ';
      append(array ? '[' : '{');
      for (let i = 0; i < count; i++) {
        append((i === 0 ? '\n' : ',\n') + childIndent);
        if (!array) append(JSON.stringify(keys[i]) + ': ');
        write(value[array ? i : keys[i]], childIndent);
      }
      if (count > 0) append('\n' + indent);
      append(array ? ']' : '}');
    }

    // Match JSON.stringify(document, null, 2) without creating the full string.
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

  async function downloadSkillShards(fetchImpl, current, downloaded, retained, signal, cryptoApi) {
    const versionBytes = await fetchJsonBytes(fetchImpl, fixedUrl('/version.json'), 'skills version.json', LIMITS.currentBytes, downloaded, signal);
    const pointer = selectSkillsRelease(decodeJson(versionBytes, 'skills version.json'), current.gameVersion);
    const manifestBytes = await fetchJsonBytes(fetchImpl, fixedUrl(pointer.manifest_path), 'skills manifest', SKILLS_MANIFEST_BYTES, downloaded, signal);
    if (await sha256(manifestBytes, cryptoApi) !== pointer.manifest_sha256) fail('skills manifest SHA-256 mismatch');
    const manifest = decodeJson(manifestBytes, 'skills manifest');
    if (!isObject(manifest) || manifest.schemaVersion !== '3.1.0') fail('skills manifest schemaVersion must be 3.1.0');
    if (manifest.gameVersion !== current.gameVersion) fail('skills manifest gameVersion mismatch');
    const { dataRevision, ...manifestFields } = manifest;
    if (dataRevision !== pointer.data_revision) fail('skills manifest dataRevision mismatch');
    const encode = doc => new TextEncoder().encode(JSON.stringify(doc, null, 2) + '\n');
    if (await sha256(encode(manifestFields), cryptoApi) !== dataRevision) fail('skills manifest dataRevision hash mismatch');
    if (!isObject(manifest.source) || !Array.isArray(manifest.files)
      || !manifest.files.every(row => isObject(row) && typeof row.kind === 'string')) fail('skills manifest files or source are invalid');

    const indexes = manifest.files.filter(row => row.kind === 'skills-index');
    if (indexes.length !== 1 || indexes[0].path !== SKILLS_INDEX_PATH) {
      fail('skills manifest must contain exactly one skills-index row at ' + SKILLS_INDEX_PATH);
    }
    const base = '/data/' + dataRevision + '/';
    async function downloadFile(row, label) {
      if (!Number.isSafeInteger(row.sizeBytes) || row.sizeBytes < 1 || row.sizeBytes > LIMITS.fileBytes
        || !isSha256(row.sha256)) fail(label + ' manifest size or SHA-256 is invalid');
      const bytes = await fetchJsonBytes(fetchImpl, fixedUrl(base + row.path), label, row.sizeBytes, downloaded, signal);
      if (bytes.length !== row.sizeBytes) fail(label + ' size mismatch');
      if (await sha256(bytes, cryptoApi) !== row.sha256) fail(label + ' SHA-256 mismatch');
      return decodeJson(bytes, label);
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
    await Promise.all(Array.from({ length: Math.min(SKILL_CONCURRENCY, items.length) }, downloadShards));
    return encodeSkillsDocument({ ...topLevelFields, items }, retained);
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
      const files = {};
      for (const k of CATEGORIES) {
        const bytes = k === 'skills'
          ? await downloadSkillShards(fetchImpl, current, downloaded, retained, internalSignal, cryptoApi)
          : await downloadCategory(fetchImpl, current, k, downloaded, internalSignal, cryptoApi);
        retained += bytes.byteLength;
        checkRetainedSize(retained);
        files[k] = bytes;
      }
      return inspectRaw({ currentBytes: copiedCurrent, files, cryptoApi });
    });
  }
  async function verifyStoredSnapshot({ currentBytes, files, cryptoApi = globalThis.crypto } = {}) {
    return inspectRaw({ currentBytes, files, cryptoApi });
  }
  return Object.freeze({ ORIGIN, CURRENT_URL, CATEGORIES, LIMITS, fetchCurrent, downloadSnapshot, verifyStoredSnapshot, sameIdentity });
});
