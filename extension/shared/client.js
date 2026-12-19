(function (root, factory) {
  const commonJs = typeof module === 'object' && module.exports;
  const api = factory(
    commonJs ? require('./loader.js') : root.W10SharedLoader,
    commonJs ? require('./document-session.js') : root.W10SharedDocumentSession
  );
  if (commonJs) module.exports = api;
  root.W10SharedClient = api;
})(typeof globalThis === 'object' ? globalThis : this, function (loaderApi, sessionApi) {
  'use strict';

  const MESSAGE_TYPE = 'W10_GET_SNAPSHOT';
  function getStatusText(result) {
    if (result && result.status === 'ready') {
      if (result.source === 'active') {
        if (result.updateStatus === 'updated') return '已載入並驗證更新資料。';
        if (result.updateStatus === 'unchanged') return '已驗證相容資料仍為最新。';
        return '已載入相容且已驗證的資料。';
      }
      if (result.source === 'previous') return '更新未完成，暫用上一份已驗證且相容的資料。';
    }
    const reason = result && (result.reason || result.updateStatus);
    const messages = {
      'unknown-identity': '無法辨識目前遊戲版本或快照，停止套用翻譯並顯示原站內容。',
      'identity-changed': '此頁面的遊戲版本或快照身分已變更，停止套用翻譯並顯示原站內容。',
      'no-compatible-release': '找不到與目前遊戲版本相容的資料，顯示原站內容。',
      'no-compatible-data': '目前沒有可用的相容資料，顯示原站內容。',
      'worker-unavailable': '本機資料服務暫時無法使用，顯示原站內容。',
      'worker-rejected': '本機資料服務拒絕了這次要求，顯示原站內容。',
      'worker-identity-mismatch': '資料服務回傳的遊戲身分不符，顯示原站內容。',
      'worker-result-invalid': '資料服務回傳內容無效，顯示原站內容。',
      'worker-snapshot-invalid': '資料完整性驗證失敗，顯示原站內容。',
      'resolution-failed': '相容資料載入失敗，顯示原站內容。',
      'storage-unavailable': '本機資料庫暫時無法使用，顯示原站內容。'
    };
    return messages[reason] || '目前沒有可用的已驗證資料，顯示原站內容。';
  }

  function original(reason, identity, updateStatus = null) {
    return Object.freeze({ status: 'original', reason, source: 'original', snapshot: null,
      identity: identity || null, updateStatus, statusText: getStatusText({ status: 'original', reason, updateStatus }) });
  }

  function bytesFromBase64(value) {
    if (typeof value !== 'string' || value.length > 4 * Math.ceil(loaderApi.LIMITS.fileBytes / 3) || value.length % 4 !== 0) {
      throw new Error('W10 worker returned malformed raw bytes');
    }
    let padding = 0;
    if (value.endsWith('=')) padding += 1;
    if (value.endsWith('==')) padding += 1;
    const payloadLength = value.length - padding;
    if ((padding === 1 && payloadLength % 4 !== 3)
      || (padding === 2 && payloadLength % 4 !== 2)
      || (padding === 0 && payloadLength % 4 !== 0)) {
      throw new Error('W10 worker returned malformed raw bytes');
    }
    for (let index = 0; index < value.length; index += 1) {
      const code = value.charCodeAt(index);
      const isAlphabet = (code >= 65 && code <= 90) || (code >= 97 && code <= 122)
        || (code >= 48 && code <= 57) || code === 43 || code === 47;
      if ((index < payloadLength && !isAlphabet) || (index >= payloadLength && code !== 61)) {
        throw new Error('W10 worker returned malformed raw bytes');
      }
    }
    const binary = atob(value);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
    return bytes;
  }

  function validateOptions(options) {
    const value = options || {};
    if (!value || typeof value !== 'object' || Array.isArray(value)
      || Object.keys(value).some((key) => !['active', 'manual'].includes(key))
      || (value.active !== undefined && typeof value.active !== 'boolean')
      || (value.manual !== undefined && typeof value.manual !== 'boolean')) {
      throw new TypeError('W10 client options are invalid');
    }
    return { active: value.active === undefined ? true : value.active, manual: value.manual === true };
  }

  function createW10Client({ runtime = globalThis.chrome && globalThis.chrome.runtime,
    loader = loaderApi, documentSession = sessionApi, cryptoApi = globalThis.crypto } = {}) {
    if (!runtime || typeof runtime.sendMessage !== 'function') throw new TypeError('chrome.runtime.sendMessage is unavailable');
    if (!loader || typeof loader.verifyStoredSnapshot !== 'function') throw new TypeError('W10 shared loader is unavailable');
    if (!documentSession || typeof documentSession.createDocumentSession !== 'function') {
      throw new TypeError('W10 document session is unavailable');
    }
    let session = null;

    async function requestAndVerify(options) {
      let identity = null;
      let response;
      try {
        response = await runtime.sendMessage({
          type: MESSAGE_TYPE,
          active: options.active,
          manual: options.manual
        });
      } catch (_) {
        return original('worker-unavailable', identity, 'worker-unavailable');
      }
      if (!response || response.ok !== true || !response.result || typeof response.result !== 'object') {
        const code = response && response.error && response.error.code;
        return original('worker-rejected', identity, typeof code === 'string' ? code : 'worker-rejected');
      }
      const result = response.result;
      if (result.source === 'original' || result.snapshot === null) {
        return original(result.reason || 'no-compatible-data', identity, result.updateStatus || result.status || null);
      }
      if (!['active', 'previous'].includes(result.source) || result.status !== 'ready') {
        return original('worker-result-invalid', identity, 'worker-result-invalid');
      }
      try {
        const raw = result.snapshot;
        if (!raw || Object.keys(raw).sort().join(',') !== 'currentBytes,digest,sizes'
          || !raw.sizes || Object.keys(raw.sizes).sort().join(',') !== [...loader.CATEGORIES].sort().join(',')
          || typeof raw.digest !== 'string' || !/^[a-f0-9]{64}$/.test(raw.digest)
          || typeof raw.currentBytes !== 'string' || raw.currentBytes.length > 4 * Math.ceil(loader.LIMITS.currentBytes / 3)) throw new Error('malformed metadata');
        const currentBytes = bytesFromBase64(raw.currentBytes); let total = currentBytes.length; const files = {};
        for (const category of loader.CATEGORIES) {
          const size = raw.sizes[category];
          if (!Number.isInteger(size) || size < 0 || size > loader.LIMITS.fileBytes || (total += size) > loader.LIMITS.snapshotBytes) throw new Error('invalid size');
          const part = await runtime.sendMessage({ type: 'W10_GET_SNAPSHOT_FILE', category, identity: result.identity, digest: raw.digest });
          if (!part || part.ok !== true || part.category !== category || part.digest !== raw.digest || !loader.sameIdentity(part.identity, result.identity)) throw new Error('snapshot changed');
          files[category] = bytesFromBase64(part.bytes);
          if (files[category].length !== size) throw new Error('file size mismatch');
        }
        const snapshot = await loader.verifyStoredSnapshot({ currentBytes, files, cryptoApi });
        if (!loader.sameIdentity(result.identity, snapshot.identity) || snapshot.digest !== raw.digest) return original('worker-identity-mismatch', null);
        identity = snapshot.identity;
        const verified = { status: 'ready', source: result.source, snapshot, identity,
          updateStatus: result.updateStatus || null };
        return Object.freeze({ ...verified, statusText: getStatusText(verified) });
      } catch (_) {
        return original('worker-snapshot-invalid', identity, 'worker-snapshot-invalid');
      }
    }

    function initialize(rawOptions = {}) {
      const options = validateOptions(rawOptions);
      if (!session) session = documentSession.createDocumentSession({ resolveSnapshot: () => requestAndVerify(options) });
      return session.initialize().then(result => Object.freeze({ ...result, statusText: getStatusText(result) }));
    }
    async function checkNow() {
      const result = await requestAndVerify({ active: true, manual: true });
      const summary = { status: result.status, source: result.source, updateStatus: result.updateStatus, reason: result.reason || null };
      return Object.freeze({ ...summary, statusText: getStatusText(summary) });
    }

    return Object.freeze({ initialize, checkNow });
  }

  function createReleaseClient({ runtime = globalThis.chrome && globalThis.chrome.runtime, cryptoApi = globalThis.crypto } = {}) {
    if (!runtime || typeof runtime.sendMessage !== 'function') throw new TypeError('chrome.runtime.sendMessage is unavailable');
    let pinned = null, initializing = null;
    const cache = new Map(), pending = new Map(), missing = new Map();
    function error(code) { const e = new Error(code); e.code = code; return e; }
    function validateDocument(doc, kind, manifest, identity) {
      if (!doc || typeof doc !== 'object' || Array.isArray(doc)) throw error('IDENTITY_MISMATCH');
      if (['skills-index', 'blessings-index', 'weapons-index'].includes(kind)) {
        if (doc.category !== kind || doc.gameVersion !== manifest.gameVersion || !Array.isArray(doc.items)) throw error('IDENTITY_MISMATCH');
      } else if (kind === 'terms') {
        if (doc.category !== 'terms' || doc.gameVersion !== manifest.gameVersion || !Array.isArray(doc.items)
          || !['1.0.0','1.1.0','1.2.0','1.3.0'].includes(doc.schemaVersion)
          || doc.schemaVersion !== manifest.source.dataSchemaVersion || doc.textBatch !== manifest.source.textBatch
          || typeof doc.sourceCommit !== 'string' || !/^[a-fA-F0-9]{40}$/.test(doc.sourceCommit)
          || typeof doc.textBatch !== 'string' || !doc.textBatch) throw error('IDENTITY_MISMATCH');
      } else if (['skill','blessing','weapon-family'].includes(kind)) {
        if (!identity || ['schemaVersion','gameVersion','sourceCommit','textBatch'].some(key => doc[key] !== identity[key])) throw error('IDENTITY_MISMATCH');
      }
      return doc;
    }
    async function verify(release, path, bytes, identity) {
      const row = release.manifest.files.find(x => x.path === path);
      if (!row) throw error('INVALID_PATH');
      const result = await loaderApi.verifyReleaseFile({ release, path, bytes: bytesFromBase64(bytes), cryptoApi });
      return validateDocument(result.document, row.kind, release.manifest, identity);
    }
    async function getFile(path) {
      if (!pinned) throw error('RELEASE_UNKNOWN');
      const row = pinned.release.manifest.files.find(entry => entry.path === path);
      if (!row) throw error('INVALID_PATH');
      if (!['skills-index','blessings-index','weapons-index','skill','blessing','weapon-family','terms','term-rules'].includes(row.kind)) throw error('UNSUPPORTED_FILE_KIND');
      if (cache.has(path)) return cache.get(path);
      if (missing.has(path)) throw missing.get(path);
      if (pending.has(path)) return pending.get(path);
      const task = (async () => {
        const response = await runtime.sendMessage({type:'W10_GET_RELEASE_FILE',dataRevision:pinned.dataRevision,path});
        if (!response || response.ok !== true) throw error(response?.error?.code || 'WORKER_UNAVAILABLE');
        if (response.dataRevision !== pinned.dataRevision || response.path !== path) throw error('IDENTITY_MISMATCH');
        const document = await verify(pinned.release,path,response.bytes,pinned.identity);
        cache.set(path,document); return document;
      })();
      pending.set(path,task);
      try { return await task; } catch (e) { if (e.code === 'RELEASE_FILE_NOT_FOUND') missing.set(path,e); throw e; }
      finally { if (pending.get(path) === task) pending.delete(path); }
    }
    async function initialize(domain, options = {}) {
      if (!['skills','blessings','weapons'].includes(domain)) throw new TypeError('invalid domain');
      if (!options || typeof options !== 'object' || Array.isArray(options)
        || Object.keys(options).some(key => !['active','manual','gameVersion'].includes(key))
        || (options.active !== undefined && typeof options.active !== 'boolean')
        || (options.manual !== undefined && typeof options.manual !== 'boolean')
        || (options.gameVersion !== undefined && (typeof options.gameVersion !== 'string' || !/^\d+(?:\.\d+){1,3}$/.test(options.gameVersion)))) throw new TypeError('invalid options');
      if (pinned && options.gameVersion !== undefined && options.gameVersion !== pinned.identity.gameVersion) return original('identity-changed',pinned.identity);
      if (pinned) {
        try { const index = await getFile('domains/' + domain + '-index.json'); return Object.freeze({...pinned.result,index}); }
        catch (e) { return original('worker-snapshot-invalid',pinned.identity,e.code || 'worker-snapshot-invalid'); }
      }
      if (initializing) { await initializing; return pinned ? initialize(domain, options) : original('no-compatible-data'); }
      initializing = (async () => {
        try {
          const response = await runtime.sendMessage({type:'W10_GET_RELEASE_INDEX',domain,...options});
          if (!response || response.ok !== true) return original('worker-rejected',null,response?.error?.code || 'worker-rejected');
          const value = response.result;
          if (!value || value.status !== 'ready') return original('no-compatible-data',null,value?.updateStatus);
          const release = await loaderApi.restoreRelease({manifest:value.manifest,dataRevision:value.dataRevision,gameVersion:options.gameVersion,cryptoApi});
          const paths = ['domains/' + domain + '-index.json','domains/terms.json'];
          const rules = release.manifest.files.filter(x => x.kind === 'term-rules');
          if (rules.length > 1 || (rules.length && rules[0].path !== 'domains/term-rules.json')) throw error('INVALID_RELEASE');
          if (rules.length) paths.push(rules[0].path);
          for (const path of paths) if (release.manifest.files.filter(x => x.path === path && x.kind === path.slice(8,-5)).length !== 1) throw error('INVALID_RELEASE');
          if (!Array.isArray(value.files) || value.files.length !== paths.length || new Set(value.files.map(x => x.path)).size !== paths.length) throw error('INVALID_RELEASE');
          const docs = {};
          for (const path of paths) { const file = value.files.find(x => x.path === path); if (!file) throw error('INVALID_RELEASE'); docs[path] = await verify(release,path,file.bytes,null); }
          const terms = docs['domains/terms.json'];
          const identity = Object.freeze(Object.fromEntries(['schemaVersion','gameVersion','sourceCommit','textBatch'].map(k => [k,terms[k]])));
          const result = Object.freeze({status:'ready',source:'active',dataRevision:value.dataRevision,identity,manifest:release.manifest,index:docs[paths[0]],terms,termRules:docs['domains/term-rules.json'] || null,updateStatus:value.updateStatus || null});
          pinned = {release,dataRevision:value.dataRevision,identity,result};
          for (const [path, doc] of Object.entries(docs)) cache.set(path,doc);
          return result;
        } catch (e) { return original('worker-snapshot-invalid',null,e.code || 'worker-snapshot-invalid'); }
      })();
      try { return await initializing; } finally { initializing = null; }
    }
    return Object.freeze({initialize,getFile});
  }

  return Object.freeze({ MESSAGE_TYPE, createW10Client, createReleaseClient, getStatusText });
});
