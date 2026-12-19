(function (root, factory) {
  const loader = typeof module === 'object' && module.exports
    ? require('./loader.js') : root.W10SharedLoader;
  const api = factory(loader);
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.W10SharedUpdateCoordinator = api;
})(typeof globalThis === 'object' ? globalThis : this, function (loader) {
  'use strict';

  const SUCCESS_INTERVAL_MS = 6 * 60 * 60 * 1000;
  const DEFAULT_RETRY_DELAYS = Object.freeze([5 * 60 * 1000, 30 * 60 * 1000, 2 * 60 * 60 * 1000, 6 * 60 * 60 * 1000]);
  function fail(message, code) {
    const error = new Error(message);
    if (code) error.code = code;
    throw error;
  }

  function isVerifiedSnapshot(value) { return !!value && value.snapshot && value.snapshot.identity; }

  function createUpdateCoordinator({ store, fetchImpl = globalThis.fetch, cryptoApi = globalThis.crypto,
    clock = () => Date.now(), loaderApi = loader,
    successIntervalMs = SUCCESS_INTERVAL_MS, retryDelaysMs = DEFAULT_RETRY_DELAYS } = {}) {
    if (!store || typeof store.readSnapshot !== 'function' || typeof store.beginCheck !== 'function'
      || typeof store.commitSnapshot !== 'function' || typeof store.getUpdateState !== 'function'
      || typeof store.recordCheckSuccess !== 'function' || typeof store.recordCheckFailure !== 'function') {
      fail('W10 snapshot store schedule API is required', 'DEPENDENCY_UNAVAILABLE');
    }
    if (!loaderApi || typeof loaderApi.fetchCurrent !== 'function' || typeof loaderApi.downloadSnapshot !== 'function'
      || typeof loaderApi.sameIdentity !== 'function' || typeof fetchImpl !== 'function' || typeof clock !== 'function') {
      fail('source-data dependencies are unavailable', 'INVALID_DEPENDENCY');
    }
    if (!Number.isFinite(successIntervalMs) || successIntervalMs < 1
      || !Array.isArray(retryDelaysMs) || retryDelaysMs.length === 0
      || retryDelaysMs.some((value) => !Number.isFinite(value) || value < 0)) {
      fail('W10 coordinator timing policy is invalid', 'INVALID_POLICY');
    }

    const inFlight = new Map();

    async function readCache() {
      try {
        const cached = await store.readSnapshot();
        return isVerifiedSnapshot(cached) ? cached : null;
      } catch (_) {
        return null;
      }
    }

    async function resolveResult(updateStatus, error) {
      const cached = await readCache();
      if (cached) {
        return Object.freeze({
          status: 'ready',
          source: cached.source,
          snapshot: cached.snapshot,
          identity: cached.snapshot.identity,
          updateStatus,
          error: error || null
        });
      }
      return Object.freeze({ status: 'original', source: 'original', snapshot: null, identity: null,
        updateStatus, error: error || null });
    }

    async function runCheck(schedule, now) {
      const checkToken = await store.beginCheck({ attemptAt: now });
      try {
        const index = await loaderApi.fetchCurrent({ fetchImpl });
        const before = await store.readSnapshot().catch(() => null);
        if (isVerifiedSnapshot(before) && before.source === 'active' && loaderApi.sameIdentity(before.snapshot.identity, index.current)) {
          const recorded = await store.recordCheckSuccess({
            checkToken, successAt: clock()
          });
          return { status: recorded ? 'unchanged' : 'stale' };
        }
        const downloaded = await loaderApi.downloadSnapshot({
          fetchImpl, currentBytes: index.currentBytes, cryptoApi
        });
        const completedAt = clock();
        const activated = await store.commitSnapshot({
          checkToken, snapshot: downloaded, completedAt
        });
        if (!activated || activated.source !== 'active') fail('verified W10 package was not atomically activated', 'ACTIVATION_FAILED');
        return { status: 'updated' };
      } catch (error) {
        const nextFailure = Math.min(schedule.failureCount || 0, retryDelaysMs.length - 1);
        try {
          await store.recordCheckFailure({
            checkToken,
            failedAt: clock(),
            nextRetryAt: clock() + retryDelaysMs[nextFailure]
          });
        } catch (_) {
          // A failed schedule write never changes the current cache or claims activation.
        }
        return { status: 'failed', error };
      }
    }

    async function runScheduledCheck(isManual) {
      const now = clock();
      let schedule;
      try { schedule = await store.getUpdateState(); }
      catch (error) { return { status: 'storage-unavailable', error }; }
      const initialOrOldSuccess = schedule.lastFailureAt === null
        && (schedule.lastSuccessAt === null || now - schedule.lastSuccessAt >= successIntervalMs);
      const retryDue = schedule.failureCount > 0 && (schedule.nextRetryAt === null || now >= schedule.nextRetryAt);
      if (!isManual() && !initialOrOldSuccess && !retryDue) return { status: 'not-due' };
      try { return await runCheck(schedule, now); }
      catch (error) { return { status: 'storage-unavailable', error }; }
    }

    async function getSnapshot({ active = true, manual = false } = {}) {
      if (active !== true && active !== false) fail('activity state must be boolean', 'INVALID_REQUEST');
      if (manual !== true && manual !== false) fail('manual state must be boolean', 'INVALID_REQUEST');
      if (!active) return resolveResult('inactive', null);

      const key = 'source-data';
      let entry = inFlight.get(key);
      if (!entry) {
        entry = { manual: manual === true, promise: null };
        entry.promise = runScheduledCheck(() => entry.manual);
        inFlight.set(key, entry);
        entry.promise.finally(() => {
          if (inFlight.get(key) === entry) inFlight.delete(key);
        }).catch(() => {});
      } else if (manual) {
        entry.manual = true;
      }

      let update;
      try { update = await entry.promise; }
      catch (error) { update = { status: 'failed', error }; }
      return resolveResult(update.status, update.error || null);
    }

    function inFlightCount() { return inFlight.size; }

    return Object.freeze({ getSnapshot, inFlightCount });
  }

  function createReleaseCoordinator({ store, loaderApi = loader, fetchImpl = globalThis.fetch,
    cryptoApi = globalThis.crypto, clock = () => Date.now(), successIntervalMs = SUCCESS_INTERVAL_MS,
    retryDelaysMs = DEFAULT_RETRY_DELAYS } = {}) {
    if (!store || !loaderApi || typeof fetchImpl !== 'function') fail('release dependencies unavailable', 'INVALID_DEPENDENCY');
    const releases = new Map(), files = new Map(), checks = new Map(), termsByRevision = new Map(), identities = new Map();
    async function restore(revision) {
      if (releases.has(revision)) return releases.get(revision);
      const manifest = await store.readManifest(revision);
      if (!manifest) fail('release is not verified', 'RELEASE_UNKNOWN');
      const release = await loaderApi.restoreRelease({ manifest, dataRevision: revision, cryptoApi });
      releases.set(revision, release);
      return release;
    }
    async function loadFile(release, path, persist = true) {
      const revision = release.manifest.dataRevision, key = JSON.stringify([revision, path]);
      if (files.has(key)) return files.get(key);
      const pending = (async () => {
        const cached = await store.readFile(revision, path);
        if (cached) {
          try { return await loaderApi.verifyReleaseFile({ release, path, bytes: cached, cryptoApi }); }
          catch (_) { await store.deleteFile(revision, path); }
        }
        const result = await loaderApi.fetchReleaseFile({ release, path, fetchImpl, cryptoApi });
        if (persist) await store.writeActiveFile(revision, path, result.bytes);
        return result;
      })();
      files.set(key, pending);
      try { return await pending; } finally { if (files.get(key) === pending) files.delete(key); }
    }
    function indexPaths(manifest, domain) {
      const wanted = [domain + '-index', 'terms'];
      const rows = wanted.map(kind => {
        const matches = manifest.files.filter(row => row.kind === kind);
        if (matches.length !== 1 || matches[0].path !== 'domains/' + kind + '.json') fail('release index or terms is missing', 'INVALID_RELEASE');
        return matches[0].path;
      });
      const rules = manifest.files.filter(row => row.kind === 'term-rules');
      if (rules.length > 1 || (rules.length && rules[0].path !== 'domains/term-rules.json')) fail('release term-rules is invalid', 'INVALID_RELEASE');
      if (rules.length) rows.push(rules[0].path);
      return rows;
    }
    async function getTerms(release, path, persist) {
      const revision = release.manifest.dataRevision;
      let pending = termsByRevision.get(revision);
      if (!pending) {
        pending = loadFile(release, path, persist).then(result => {
          validateTerms(result.document, release.manifest);
          return result;
        });
        termsByRevision.set(revision, pending);
        pending.catch(() => { if (termsByRevision.get(revision) === pending) termsByRevision.delete(revision); });
      }
      return pending;
    }
    async function prepare(release, domain, persist = true) {
      const paths = indexPaths(release.manifest, domain);
      const result = await Promise.all(paths.map(async (path, index) => ({ path,
        ...(index === 1 ? await getTerms(release, path, persist) : await loadFile(release, path, persist)) })));
      const index = result[0].document, terms = result[1].document;
      if (!index || index.gameVersion !== release.manifest.gameVersion || index.category !== domain + '-index' || !Array.isArray(index.items)) {
        fail('release index identity is invalid', 'IDENTITY_MISMATCH');
      }
      validateTerms(terms, release.manifest);
      return result.map(({ path, bytes }) => ({ path, bytes }));
    }
    function validateTerms(terms, manifest) {
      if (!terms || terms.category !== 'terms' || terms.gameVersion !== manifest.gameVersion || !Array.isArray(terms.items)
        || !['1.0.0', '1.1.0', '1.2.0', '1.3.0'].includes(terms.schemaVersion)
        || typeof terms.sourceCommit !== 'string' || !/^[a-fA-F0-9]{40}$/.test(terms.sourceCommit)
        || typeof terms.textBatch !== 'string' || !terms.textBatch || !manifest.source
        || terms.schemaVersion !== manifest.source.dataSchemaVersion || terms.textBatch !== manifest.source.textBatch) fail('terms identity is invalid', 'IDENTITY_MISMATCH');
    }
    function validateStoredIdentity(identity, manifest) {
      if (!identity || identity.dataRevision !== manifest.dataRevision || identity.gameVersion !== manifest.gameVersion
        || !manifest.source || identity.schemaVersion !== manifest.source.dataSchemaVersion
        || identity.textBatch !== manifest.source.textBatch
        || typeof identity.sourceCommit !== 'string' || !/^[a-fA-F0-9]{40}$/.test(identity.sourceCommit)
        || !['1.0.0', '1.1.0', '1.2.0', '1.3.0'].includes(identity.schemaVersion)
        || typeof identity.textBatch !== 'string' || !identity.textBatch) fail('stored terms identity is invalid', 'IDENTITY_MISMATCH');
      return identity;
    }
    async function run(domain, gameVersion, isManual) {
      const state = await store.readReleaseState(domain, gameVersion), now = clock();
      const due = state.failureCount > 0 ? state.nextRetryAt === null || now >= state.nextRetryAt
        : state.lastSuccessAt === null || now - state.lastSuccessAt >= successIntervalMs;
      if (!isManual() && !due) return { status: 'not-due' };
      const token = await store.beginReleaseCheck(domain, now, gameVersion);
      try {
        const release = await loaderApi.fetchRelease({ fetchImpl, gameVersion, cryptoApi });
        const readyFiles = await prepare(release, domain, false);
        const terms = (await getTerms(release, indexPaths(release.manifest, domain)[1], false)).document;
        const identity = { dataRevision: release.manifest.dataRevision, schemaVersion: terms.schemaVersion,
          gameVersion: terms.gameVersion, sourceCommit: terms.sourceCommit, textBatch: terms.textBatch };
        const activation = await store.activateRelease({ domain, gameVersion, checkToken: token, revision: release.manifest.dataRevision,
          manifest: release.manifest, identity, completedAt: clock(), files: readyFiles });
        if (activation?.status === 'superseded') return { status: 'superseded' };
        releases.set(release.manifest.dataRevision, release);
        identities.set(release.manifest.dataRevision, validateStoredIdentity(identity, release.manifest));
        return { status: state.activeRevision === release.manifest.dataRevision ? 'unchanged' : 'updated' };
      } catch (error) {
        const delay = retryDelaysMs[Math.min(state.failureCount || 0, retryDelaysMs.length - 1)];
        await store.failReleaseCheck({ domain, gameVersion, checkToken: token, nextRetryAt: clock() + delay }).catch(() => {});
        return { status: 'failed', error };
      }
    }
    async function getReleaseIndex({ domain, active = true, manual = false, gameVersion } = {}) {
      if (!['skills', 'blessings', 'weapons'].includes(domain)) fail('invalid domain', 'INVALID_REQUEST');
      const key = JSON.stringify([domain, gameVersion ?? null]);
      let update = { status: 'inactive' };
      if (active) {
        let entry = checks.get(key);
        if (!entry) {
          entry = { manual, promise: null };
          entry.promise = run(domain, gameVersion, () => entry.manual);
          checks.set(key, entry);
        } else if (manual) entry.manual = true;
        try { update = await entry.promise; } finally { if (checks.get(key) === entry) checks.delete(key); }
      }
      const state = await store.readReleaseState(domain, gameVersion);
      if (!state.activeRevision) return { status: 'original', updateStatus: update.status, dataRevision: null, manifest: null, files: [] };
      const release = await restore(state.activeRevision);
      return { status: 'ready', updateStatus: update.status, dataRevision: state.activeRevision,
        manifest: release.manifest, files: await prepare(release, domain) };
    }
    async function getReleaseFile({ dataRevision, path } = {}) {
      const release = await restore(dataRevision);
      const row = release.manifest.files.find(entry => entry.path === path);
      if (!row) fail('release file is undeclared', 'INVALID_PATH');
      const result = await loadFile(release, path);
      if (['skill', 'blessing', 'weapon-family'].includes(row.kind)) {
        let storedIdentity = identities.get(dataRevision);
        if (!storedIdentity) {
          storedIdentity = await store.readReleaseIdentity(dataRevision);
          if (storedIdentity) identities.set(dataRevision, validateStoredIdentity(storedIdentity, release.manifest));
        }
        const terms = storedIdentity ? validateStoredIdentity(storedIdentity, release.manifest)
          : (await getTerms(release, indexPaths(release.manifest, row.kind === 'skill' ? 'skills'
            : row.kind === 'blessing' ? 'blessings' : 'weapons')[1], true)).document;
        if (!result.document || ['schemaVersion', 'gameVersion', 'sourceCommit', 'textBatch']
          .some(key => result.document[key] !== terms[key])) fail('release file identity differs from terms', 'IDENTITY_MISMATCH');
      }
      return { dataRevision, path, bytes: result.bytes };
    }
    return Object.freeze({ getReleaseIndex, getReleaseFile });
  }
  return Object.freeze({ SUCCESS_INTERVAL_MS, DEFAULT_RETRY_DELAYS, createUpdateCoordinator, createReleaseCoordinator });
});
