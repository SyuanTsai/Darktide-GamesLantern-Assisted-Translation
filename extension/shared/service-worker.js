'use strict';

if (typeof importScripts === 'function' && typeof module === 'undefined') {
  importScripts('source-data-contract.js', 'loader.js', 'snapshot-store.js', 'update-coordinator.js');
}

(function (root, factory) {
  const commonJs = typeof module === 'object' && module.exports;
  const api = factory(
    commonJs ? require('./loader.js') : root.W10SharedLoader,
    commonJs ? require('./snapshot-store.js') : root.W10SharedSnapshotStore,
    commonJs ? require('./update-coordinator.js') : root.W10SharedUpdateCoordinator
  );
  if (commonJs) module.exports = api;
  root.W10SharedServiceWorker = api;
  if (!commonJs && root.chrome && root.chrome.runtime && root.chrome.runtime.onMessage) {
    root.__W10_BOOT_MARKER = Date.now().toString(36) + '-' + Math.random().toString(36).slice(2);
    root.__W10_BOOT_TIME_ORIGIN = root.performance && root.performance.timeOrigin;
    const store = root.W10SharedSnapshotStore.createReleaseStore();
    const releaseCoordinator = root.W10SharedUpdateCoordinator.createReleaseCoordinator({
      store,
      fetchImpl: root.fetch.bind(root)
    });
    root.chrome.runtime.onMessage.addListener(api.createMessageHandler({
      runtime: root.chrome.runtime,
      releaseCoordinator
    }));
  }
})(typeof globalThis === 'object' ? globalThis : this, function (loaderApi, storeApi, coordinatorApi) {
  'use strict';

  const MESSAGE_TYPE = 'W10_GET_SNAPSHOT';
  const FILE_MESSAGE_TYPE = 'W10_GET_SNAPSHOT_FILE';
  const RELEASE_INDEX_MESSAGE_TYPE = 'W10_GET_RELEASE_INDEX';
  const RELEASE_FILE_MESSAGE_TYPE = 'W10_GET_RELEASE_FILE';
  // 32 MiB base64 約 42.7 MiB；預留 1 MiB 包裝仍低於 64 MiB。
  if (4 * Math.ceil(loaderApi.LIMITS.fileBytes / 3) + 1024 * 1024 >= 64 * 1024 * 1024) throw new Error('message limit exceeded');
  const BASE64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const GAME_ORIGIN = 'https://darktide.gameslantern.com';

  function errorResponse(code) {
    return { ok: false, error: { code } };
  }

  function exactKeys(value, required, optional) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
    const keys = Object.keys(value);
    if (required.some((key) => !Object.hasOwn(value, key))) return false;
    const allowed = new Set(required.concat(optional));
    return keys.every((key) => allowed.has(key));
  }

  function validExtensionAddress(value, extensionId) {
    if (typeof value !== 'string' || value.length === 0) return false;
    try {
      const parsed = new URL(value);
      return parsed.protocol === 'chrome-extension:' && parsed.hostname === extensionId
        && parsed.username === '' && parsed.password === '' && parsed.port === '';
    } catch (_) { return false; }
  }

  function supportedGamePath(pathname) {
    return typeof pathname === 'string'
      && /^\/(?:build-editor|abilities(?:\/[a-z0-9-]+)?|weapon-blessing-traits|weapons(?:\/[a-z0-9-]+){1,2})\/?$/i.test(pathname);
  }

  function validGamePageSender(sender) {
    if (!sender || sender.frameId !== 0 || !sender.tab || !Number.isInteger(sender.tab.id)
      || sender.tab.id < 0 || sender.origin !== GAME_ORIGIN || typeof sender.url !== 'string') return false;
    try {
      const parsed = new URL(sender.url);
      return parsed.protocol === 'https:' && parsed.hostname === 'darktide.gameslantern.com'
        && parsed.origin === GAME_ORIGIN && !parsed.username && !parsed.password && !parsed.port
        && supportedGamePath(parsed.pathname);
    } catch (_) { return false; }
  }

  function trustedSender(sender, runtimeId) {
    if (!sender || typeof runtimeId !== 'string' || sender.id !== runtimeId) return false;
    const addresses = [sender.origin, sender.url].filter((value) => value !== undefined && value !== null);
    if (addresses.length > 0 && addresses.every((value) => validExtensionAddress(value, runtimeId))) return true;
    return validGamePageSender(sender);
  }

  function bytesToBase64(value) {
    const bytes = value instanceof Uint8Array ? value : new Uint8Array(value);
    const encoded = [];
    const alignedChunkSize = 3 * 16 * 1024;
    for (let offset = 0; offset < bytes.length; offset += alignedChunkSize) {
      const end = Math.min(bytes.length, offset + alignedChunkSize);
      let binary = '';
      for (let index = offset; index < end; index += 1) binary += String.fromCharCode(bytes[index]);
      if (typeof btoa === 'function') {
        encoded.push(btoa(binary));
      } else {
        let output = '';
        for (let index = 0; index < binary.length; index += 3) {
          const first = binary.charCodeAt(index);
          const hasSecond = index + 1 < binary.length;
          const hasThird = index + 2 < binary.length;
          const second = hasSecond ? binary.charCodeAt(index + 1) : 0;
          const third = hasThird ? binary.charCodeAt(index + 2) : 0;
          const packed = (first << 16) | (second << 8) | third;
          output += BASE64[(packed >>> 18) & 63] + BASE64[(packed >>> 12) & 63]
            + (hasSecond ? BASE64[(packed >>> 6) & 63] : '=') + (hasThird ? BASE64[packed & 63] : '=');
        }
        encoded.push(output);
      }
    }
    return encoded.join('');
  }

  function serializeResult(result) {
    const snapshot = result.snapshot;
    return { status: result.status, source: result.source, identity: result.identity,
      updateStatus: result.updateStatus || null, reason: result.reason || null,
      errorCode: result.error && result.error.code ? String(result.error.code) : null,
      snapshot: snapshot ? { currentBytes: bytesToBase64(snapshot.currentBytes), digest: snapshot.digest,
        sizes: Object.fromEntries(loaderApi.CATEGORIES.map(k => [k, snapshot.files[k].byteLength])) } : null };
  }

  function createMessageHandler({ runtime, coordinator, releaseCoordinator } = {}) {
    if (!runtime || typeof runtime.id !== 'string' || (!coordinator && !releaseCoordinator) || (coordinator && typeof coordinator.getSnapshot !== 'function')) {
      throw new TypeError('W10 message handler requires runtime and coordinator');
    }
    return function handleMessage(message, sender, sendResponse) {
      if (typeof sendResponse !== 'function') return false;
      if (!trustedSender(sender, runtime.id)) {
        sendResponse(errorResponse('UNTRUSTED_SENDER'));
        return false;
      }
      if (message && (message.type === RELEASE_INDEX_MESSAGE_TYPE || message.type === RELEASE_FILE_MESSAGE_TYPE)) {
        const isIndex = message.type === RELEASE_INDEX_MESSAGE_TYPE;
        const safePath = path => typeof path === 'string'
          && /^domains\/(?:[A-Za-z0-9_-][A-Za-z0-9._-]*\/)*[A-Za-z0-9_-][A-Za-z0-9._-]*\.json$/.test(path)
          && !path.split('/').some(part => part === '.' || part === '..');
        if (isIndex ? (!exactKeys(message, ['type', 'domain'], ['active', 'manual', 'gameVersion'])
          || !['skills', 'blessings', 'weapons'].includes(message.domain)
          || (message.active !== undefined && typeof message.active !== 'boolean')
          || (message.manual !== undefined && typeof message.manual !== 'boolean')
          || (message.gameVersion !== undefined && (typeof message.gameVersion !== 'string' || !/^\d+(?:\.\d+){1,3}$/.test(message.gameVersion))))
          : (!exactKeys(message, ['type', 'dataRevision', 'path'], [])
          || typeof message.dataRevision !== 'string' || !/^[a-f0-9]{64}$/.test(message.dataRevision) || !safePath(message.path))) {
          sendResponse(errorResponse('INVALID_MESSAGE')); return false;
        }
        if (!releaseCoordinator || typeof releaseCoordinator[isIndex ? 'getReleaseIndex' : 'getReleaseFile'] !== 'function') {
          sendResponse(errorResponse('DEPENDENCY_UNAVAILABLE')); return false;
        }
        Promise.resolve().then(() => isIndex
          ? releaseCoordinator.getReleaseIndex({ domain: message.domain, active: message.active === undefined ? true : message.active,
            manual: message.manual === true, gameVersion: message.gameVersion })
          : releaseCoordinator.getReleaseFile({ dataRevision: message.dataRevision, path: message.path }))
          .then(result => {
            if (isIndex) return sendResponse({ ok: true, result: { ...result,
              files: result.files.map(file => ({ path: file.path, bytes: bytesToBase64(file.bytes) })) } });
            return sendResponse({ ok: true, dataRevision: result.dataRevision, path: result.path, bytes: bytesToBase64(result.bytes) });
          }).catch(error => sendResponse(errorResponse(error && error.code ? String(error.code) : 'UPDATE_FAILED')));
        return true;
      }
      if (!coordinator) { sendResponse(errorResponse('INVALID_MESSAGE')); return false; }
      const isFile = message && message.type === FILE_MESSAGE_TYPE;
      if (isFile ? (!exactKeys(message, ['type', 'category', 'identity', 'digest'], [])
        || !loaderApi.CATEGORIES.includes(message.category) || typeof message.digest !== 'string'
        || !/^[a-f0-9]{64}$/.test(message.digest) || !exactKeys(message.identity, ['schemaVersion','gameVersion','sourceCommit','textBatch'], []))
        : (!exactKeys(message, ['type'], ['active', 'manual']) || message.type !== MESSAGE_TYPE
        || (message.active !== undefined && typeof message.active !== 'boolean')
        || (message.manual !== undefined && typeof message.manual !== 'boolean'))) {
        sendResponse(errorResponse('INVALID_MESSAGE')); return false;
      }
      Promise.resolve(coordinator.getSnapshot(isFile ? { active: false, manual: false } : {
        active: message.active === undefined ? true : message.active, manual: message.manual === true
      })).then((result) => {
        if (!isFile) return sendResponse({ ok: true, result: serializeResult(result) });
        const snapshot = result.snapshot;
        if (!snapshot || snapshot.digest !== message.digest || !loaderApi.sameIdentity(snapshot.identity, message.identity)) return sendResponse(errorResponse('SNAPSHOT_CHANGED'));
        return sendResponse({ ok: true, identity: snapshot.identity, digest: snapshot.digest, category: message.category, bytes: bytesToBase64(snapshot.files[message.category]) });
      }, (error) => sendResponse(errorResponse(error && error.code ? String(error.code) : 'UPDATE_FAILED')));
      return true;
    };
  }

  return Object.freeze({ MESSAGE_TYPE, FILE_MESSAGE_TYPE, RELEASE_INDEX_MESSAGE_TYPE, RELEASE_FILE_MESSAGE_TYPE, createMessageHandler, serializeResult, trustedSender,
    supportedGamePath });
});
