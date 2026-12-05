const test = require('node:test');
const assert = require('node:assert/strict');
const { webcrypto } = require('node:crypto');
const { createHash } = require('node:crypto');
const { memoryIndexedDB } = require('../helpers/memory-indexeddb.cjs');
const { raw, localSource, skillTransport } = require('../helpers/source-data-server.cjs');
const { fixture } = require('../helpers/source-data-fixture.cjs');
const loader = require('../../extension/shared/loader.js');
const { createSnapshotStore, DATABASE_NAME } = require('../../extension/shared/snapshot-store.js');
const { createReleaseStore } = require('../../extension/shared/snapshot-store.js');
const { createUpdateCoordinator, SUCCESS_INTERVAL_MS, DEFAULT_RETRY_DELAYS } = require('../../extension/shared/update-coordinator.js');
const { createReleaseCoordinator } = require('../../extension/shared/update-coordinator.js');
function setup() {
  const indexedDB = memoryIndexedDB(); const store = createSnapshotStore({ indexedDB, cryptoApi: webcrypto });
  return { indexedDB, store, db: () => indexedDB.databases.get(DATABASE_NAME) };
}
async function snapshot(version) { return loader.verifyStoredSnapshot({ ...raw(fixture(version)), cryptoApi: webcrypto }); }
async function commit(store, version) { return store.commitSnapshot({ checkToken: await store.beginCheck(), snapshot: await snapshot(version) }); }
// Scenario: Given an activated release, a restart, and an absent detail on the old revision.
// Purpose: Revalidate cached files and isolate missing details without switching revision or rechecking the pointer.
test('UnitT06_release排程與重啟固定版本隔離失敗', async () => {
  const store = createReleaseStore({ indexedDB: memoryIndexedDB() }), revision = 'a'.repeat(64);
  const paths = ['domains/skills-index.json', 'domains/terms.json'];
  const manifest = { dataRevision: revision, gameVersion: '1.13.4', source: { dataSchemaVersion: '1.0.0', textBatch: 'batch' }, files: paths.map(path => ({ path, kind: path.includes('skills') ? 'skills-index' : 'terms' })) };
  manifest.files.push({ path: 'domains/missing.json', kind: 'skill' });
  let pointerCalls = 0, detailCalls = 0;
  const release = { manifest };
  const loaderApi = {
    async fetchRelease() { pointerCalls++; return release; },
    async restoreRelease({ manifest: value }) { return { manifest: value }; },
    async fetchReleaseFile({ path }) { detailCalls++; if (path.endsWith('missing.json')) { const e = new Error('404'); e.code = 'RELEASE_FILE_NOT_FOUND'; throw e; } const document = path.endsWith('terms.json') ? { category: 'terms', gameVersion: '1.13.4', schemaVersion: '1.0.0', sourceCommit: 'b'.repeat(40), textBatch: 'batch', items: [] } : { category: 'skills-index', gameVersion: '1.13.4', items: [] }; return { bytes: new TextEncoder().encode(JSON.stringify(document)), document }; },
    async verifyReleaseFile({ bytes }) { return { bytes, document: JSON.parse(new TextDecoder().decode(bytes)) }; }
  };
  const options = { store, loaderApi, fetchImpl: async () => {}, cryptoApi: webcrypto, clock: () => 10 };
  let coordinator = createReleaseCoordinator(options);
  const first = await coordinator.getReleaseIndex({ domain: 'skills', manual: true });
  assert.equal(first.dataRevision, revision); assert.equal(first.files.length, 2); assert.equal(pointerCalls, 1);
  coordinator = createReleaseCoordinator(options);
  await assert.rejects(coordinator.getReleaseFile({ dataRevision: revision, path: 'domains/missing.json' }), { code: 'RELEASE_FILE_NOT_FOUND' });
  assert.equal((await coordinator.getReleaseFile({ dataRevision: revision, path: paths[0] })).dataRevision, revision);
  assert.equal(pointerCalls, 1); assert.equal(detailCalls, 3);
  await coordinator.getReleaseIndex({ domain: 'skills', manual: true }); assert.equal(pointerCalls, 2);
  store.close();
});
// Scenario: Given a verified release whose detail identity differs from its terms.
// Purpose: Reject that detail alone without treating manifest.source.commit as the data commit.
test('UnitT07_release明細須符合同版術語資料身分', async () => {
  const baseStore = createReleaseStore({ indexedDB: memoryIndexedDB() }), revision = 'c'.repeat(64);
  let termsReads = 0, identityReads = 0;
  const store = { ...baseStore, async readFile(rev, path) { if (path === 'domains/terms.json') termsReads++; return baseStore.readFile(rev, path); },
    async readReleaseIdentity(rev) { identityReads++; return baseStore.readReleaseIdentity(rev); } };
  const identity = { schemaVersion: '1.0.0', gameVersion: '1.13.4', sourceCommit: 'b'.repeat(40), textBatch: 'batch' };
  const manifest = { dataRevision: revision, gameVersion: identity.gameVersion, source: { dataSchemaVersion: identity.schemaVersion, textBatch: identity.textBatch }, files: [
    { kind: 'skills-index', path: 'domains/skills-index.json' }, { kind: 'terms', path: 'domains/terms.json' },
    { kind: 'skill', path: 'domains/skills/a.json' }
  ] };
  const loaderApi = {
    async fetchRelease() { return { manifest }; }, async restoreRelease({ manifest: value }) { return { manifest: value }; },
    async fetchReleaseFile({ path }) {
      const document = path.endsWith('terms.json') ? { ...identity, category: 'terms', items: [] }
        : path.endsWith('skills-index.json') ? { gameVersion: identity.gameVersion, category: 'skills-index', items: [] }
          : { ...identity, sourceCommit: 'd'.repeat(40), category: 'skills', items: [] };
      return { bytes: new TextEncoder().encode(JSON.stringify(document)), document };
    },
    async verifyReleaseFile({ bytes }) { return { bytes, document: JSON.parse(new TextDecoder().decode(bytes)) }; }
  };
  const coordinator = createReleaseCoordinator({ store, loaderApi, fetchImpl: async () => {}, cryptoApi: webcrypto, clock: () => 10 });
  assert.equal((await coordinator.getReleaseIndex({ domain: 'skills' })).status, 'ready');
  await assert.rejects(coordinator.getReleaseFile({ dataRevision: revision, path: 'domains/skills/a.json' }), { code: 'IDENTITY_MISMATCH' });
  await assert.rejects(coordinator.getReleaseFile({ dataRevision: revision, path: 'domains/skills/a.json' }), { code: 'IDENTITY_MISMATCH' });
  assert.equal(termsReads, 1);
  assert.equal(identityReads, 0);
  assert.equal((await coordinator.getReleaseIndex({ domain: 'skills', active: false })).status, 'ready');
  store.close();
});
// Scenario: Given two published revisions with the same Source-Data identity.
// Purpose: Recheck the pointer, pin the old manifest through restart, and recover corrupt cached bytes.
test('InterT08_release實際loader保留舊版並重取損毀快取', async () => {
  const data = fixture(), sha = b => createHash('sha256').update(b).digest('hex');
  const encode = value => JSON.stringify(value, null, 2) + '\n';
  function publication(tag) {
    const web = skillTransport(data, { editManifest(m) { m.source = { repository: 'SyuanTsai/DarkTide-Source-Data', commit: (tag === 'one' ? 'a' : 'c').repeat(40), dataSchemaVersion: data.terms.schemaVersion, textBatch: data.terms.textBatch }; m.files.sort((a,b) => a.path.localeCompare(b.path)); } });
    const oldBase = web.manifestPath.slice(0, -'manifest.json'.length);
    const manifest = JSON.parse(web.routes[web.manifestPath].body); delete manifest.dataRevision;
    const terms = encode(data.terms);
    manifest.files.push({ kind: 'terms', path: 'domains/terms.json', sizeBytes: Buffer.byteLength(terms), sha256: sha(terms), dependencies: [] });
    manifest.files.sort((a,b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
    manifest.dataRevision = sha(encode(manifest)); const base = '/data/' + manifest.dataRevision + '/';
    const routes = {};
    for (const [path, route] of Object.entries(web.routes)) if (path.startsWith(oldBase) && path !== web.manifestPath) routes[base + path.slice(oldBase.length)] = route;
    routes[base + 'domains/terms.json'] = { body: terms };
    const body = encode(manifest); routes[base + 'manifest.json'] = { body };
    routes['/version.json'] = { body: encode({ schema_version: 3, game_version: manifest.gameVersion, data_revision: manifest.dataRevision,
      game_releases: [{ game_version: manifest.gameVersion, data_revision: manifest.dataRevision, manifest_path: base + 'manifest.json', manifest_sha256: sha(body) }] }) };
    return { routes, manifest, base };
  }
  const first = publication('one'), second = publication('two'), routes = { ...first.routes }; const calls = [];
  const fetchImpl = async url => { const path = new URL(url).pathname; calls.push(path); const route = routes[path]; const response = new Response(route?.body, { status: route ? 200 : 404, headers: { 'content-type': 'application/json' } }); return { status: response.status, ok: response.ok, redirected: false, url, headers: response.headers, body: response.body }; };
  const store = createReleaseStore({ indexedDB: memoryIndexedDB() }); const options = { store, fetchImpl, cryptoApi: webcrypto, clock: () => 100 };
  let coordinator = createReleaseCoordinator(options);
  assert.equal((await coordinator.getReleaseIndex({ domain: 'skills' })).dataRevision, first.manifest.dataRevision);
  Object.assign(routes, second.routes);
  assert.equal((await coordinator.getReleaseIndex({ domain: 'skills', manual: true })).dataRevision, second.manifest.dataRevision);
  coordinator = createReleaseCoordinator(options);
  const oldTerms = routes[first.base + 'domains/terms.json']; delete routes[first.base + 'domains/terms.json'];
  const path = first.manifest.files.find(row => row.kind === 'skill').path;
  const detail = await coordinator.getReleaseFile({ dataRevision: first.manifest.dataRevision, path });
  assert.equal(detail.dataRevision, first.manifest.dataRevision);
  routes[first.base + 'domains/terms.json'] = oldTerms;
  await store.writeFile(first.manifest.dataRevision, path, new Uint8Array([1]));
  await coordinator.getReleaseFile({ dataRevision: first.manifest.dataRevision, path });
  assert.equal(calls.filter(x => x === first.base + path).length, 2);
  await Promise.all([coordinator.getReleaseFile({ dataRevision: first.manifest.dataRevision, path }),
    coordinator.getReleaseFile({ dataRevision: first.manifest.dataRevision, path })]);
  assert.equal(calls.filter(x => x === first.base + path).length, 3);
  assert.equal(await store.readFile(first.manifest.dataRevision, path), null);
  const saved = routes[first.base + path]; delete routes[first.base + path];
  await assert.rejects(coordinator.getReleaseFile({ dataRevision: first.manifest.dataRevision, path }), { code: 'RELEASE_FILE_NOT_FOUND' });
  assert.equal((await coordinator.getReleaseFile({ dataRevision: first.manifest.dataRevision, path: 'domains/skills-index.json' })).dataRevision, first.manifest.dataRevision);
  routes[first.base + path] = saved;
  assert.equal((await coordinator.getReleaseFile({ dataRevision: first.manifest.dataRevision, path })).dataRevision, first.manifest.dataRevision);
  const requestCount = calls.length;
  await assert.rejects(coordinator.getReleaseFile({ dataRevision: first.manifest.dataRevision, path: 'domains/undeclared.json' }), { code: 'INVALID_PATH' });
  assert.equal(calls.length, requestCount);
  assert.equal(calls.filter(x => x === '/version.json').length, 2);
  store.close();
});
// Scenario: Given an automatic check that is still reading schedule, When a manual check joins it.
// Purpose: Merge the work and honor the manual override even when the automatic check is not due.
test('UnitT09_release手動請求合併時仍觸發排程', async () => {
  let unblock, started;
  const gate = new Promise(resolve => { unblock = resolve; });
  const entered = new Promise(resolve => { started = resolve; }); let calls = 0;
  const baseStore = createReleaseStore({ indexedDB: memoryIndexedDB() });
  const token = await baseStore.beginReleaseCheck('skills', 0);
  await baseStore.activateRelease({ domain: 'skills', checkToken: token, revision: 'a'.repeat(64), manifest: { dataRevision: 'a'.repeat(64) }, completedAt: 10 });
  const store = { ...baseStore, async readReleaseState(...args) { if (!calls++) { started(); await gate; } return baseStore.readReleaseState(...args); } };
  const loaderApi = { async fetchRelease() { throw Object.assign(new Error('offline'), { code: 'OFFLINE' }); }, async restoreRelease() { throw new Error('ignored'); } };
  let fetches = 0; loaderApi.fetchRelease = async () => { fetches++; throw new Error('offline'); };
  const coordinator = createReleaseCoordinator({ store, loaderApi, fetchImpl: async () => {}, cryptoApi: webcrypto, clock: () => 11 });
  const automatic = coordinator.getReleaseIndex({ domain: 'skills' }).catch(() => {});
  await entered;
  const manual = coordinator.getReleaseIndex({ domain: 'skills', manual: true }).catch(() => {});
  unblock(); await Promise.all([automatic, manual]); assert.equal(fetches, 1);
  store.close();
});
// Scenario: Given two overlapping domain checks complete newest first.
// Purpose: Atomically save a verified manifest and prevent stale activation from replacing it.
test('UnitT05_release啟用拒絕過期generation', async () => {
  const store = createReleaseStore({ indexedDB: memoryIndexedDB() });
  const old = await store.beginReleaseCheck('skills', 10);
  const current = await store.beginReleaseCheck('skills', 11);
  const revision = 'b'.repeat(64);
  await store.activateRelease({ domain: 'skills', checkToken: current, revision, manifest: { dataRevision: revision }, completedAt: 12 });
  await assert.rejects(store.activateRelease({ domain: 'skills', checkToken: old, revision: 'a'.repeat(64), manifest: {}, completedAt: 13 }), { code: 'STALE_CHECK' });
  assert.equal((await store.readReleaseState('skills')).activeRevision, revision);
  assert.equal((await store.readManifest(revision)).dataRevision, revision);
  store.close();
});
// Scenario: Given multiple active domains and an older page after replacement.
// Purpose: Remove only unreferenced revision files, preserve manifests, and prevent obsolete cache repopulation.
test('UnitT04_release啟用清理未引用版本且舊頁不回填', async () => {
  const store = createReleaseStore({ indexedDB: memoryIndexedDB() }), a = 'a'.repeat(64), b = 'b'.repeat(64);
  const activate = async (domain, revision) => {
    const checkToken = await store.beginReleaseCheck(domain, 1);
    return store.activateRelease({ domain, checkToken, revision, manifest: { dataRevision: revision }, completedAt: 2,
      files: [{ path: 'domains/terms.json', bytes: Uint8Array.of(revision === a ? 1 : 2) }] });
  };
  await activate('skills', a); await activate('weapons', a); await activate('skills', b);
  assert.deepEqual([...await store.readFile(a, 'domains/terms.json')], [1]);
  await activate('weapons', b);
  assert.equal(await store.readFile(a, 'domains/terms.json'), null);
  assert.equal((await store.readManifest(a)).dataRevision, a);
  assert.equal(await store.writeActiveFile(a, 'domains/terms.json', Uint8Array.of(3)), false);
  assert.equal(await store.readFile(a, 'domains/terms.json'), null);
  assert.deepEqual([...await store.readFile(b, 'domains/terms.json')], [2]);
  store.close();
});
// Scenario: Given active and historical manifests, When caching an active detail.
// Purpose: Avoid loading full manifest values on the per-file hot path.
test('UnitT01_release明細寫入不載入歷史manifest', async () => {
  let allReads = 0;
  const indexedDB = memoryIndexedDB({ onOperation(store, operation) { if (store === 'releaseManifests' && operation === 'getAll') allReads++; } });
  const store = createReleaseStore({ indexedDB }), revision = 'a'.repeat(64), checkToken = await store.beginReleaseCheck('skills', 1);
  await store.activateRelease({ domain: 'skills', checkToken, revision, manifest: {}, completedAt: 2 });
  allReads = 0;
  assert.equal(await store.writeActiveFile(revision, 'domains/a.json', Uint8Array.of(1)), true);
  assert.equal(allReads, 0);
  store.close();
});
// Scenario: Given cold default and explicit scopes check the same actual version, newer finishes first.
// Purpose: Adopt the accepted revision in both directions without writing the stale manifest or files.
test('UnitT03_release冷別名採用較新已驗版本', async () => {
  for (const oldVersion of [undefined, '1.13.4']) {
    const store = createReleaseStore({ indexedDB: memoryIndexedDB() }), newerVersion = oldVersion ? undefined : '1.13.4';
    const old = await store.beginReleaseCheck('skills', 1, oldVersion);
    const newer = await store.beginReleaseCheck('skills', 2, newerVersion);
    await store.activateRelease({ domain: 'skills', gameVersion: newerVersion, checkToken: newer, revision: 'b'.repeat(64), manifest: { gameVersion: '1.13.4', dataRevision: 'b'.repeat(64) }, completedAt: 3 });
    const result = await store.activateRelease({ domain: 'skills', gameVersion: oldVersion, checkToken: old, revision: 'a'.repeat(64), manifest: { gameVersion: '1.13.4' }, completedAt: 4, files: [{ path: 'domains/a.json', bytes: Uint8Array.of(1) }] });
    assert.deepEqual(result, { status: 'superseded', dataRevision: 'b'.repeat(64) });
    assert.equal((await store.readReleaseState('skills', oldVersion)).activeRevision, 'b'.repeat(64));
    assert.equal(await store.readManifest('a'.repeat(64)), null);
    assert.equal(await store.readFile('a'.repeat(64), 'domains/a.json'), null);
    store.close();
  }
});
// Scenario: Given both aliases start at A, an older B completes before the later C.
// Purpose: The newer successful check must activate C even though alias synchronization moved its starting pointer.
test('UnitT11_release較晚檢查可覆蓋別名更新', async () => {
  const store = createReleaseStore({ indexedDB: memoryIndexedDB() }), v = '1.13.4', a = 'a'.repeat(64), b = 'b'.repeat(64), c = 'c'.repeat(64);
  const initial = await store.beginReleaseCheck('skills', 0);
  await store.activateRelease({ domain: 'skills', checkToken: initial, revision: a, manifest: { gameVersion: v }, completedAt: 1 });
  const seed = await store.beginReleaseCheck('skills', 2, v);
  await store.activateRelease({ domain: 'skills', gameVersion: v, checkToken: seed, revision: a, manifest: { gameVersion: v }, completedAt: 3 });
  const older = await store.beginReleaseCheck('skills', 4), newer = await store.beginReleaseCheck('skills', 5, v);
  await store.activateRelease({ domain: 'skills', checkToken: older, revision: b, manifest: { gameVersion: v }, completedAt: 6 });
  await store.activateRelease({ domain: 'skills', gameVersion: v, checkToken: newer, revision: c, manifest: { gameVersion: v }, completedAt: 7 });
  assert.equal((await store.readReleaseState('skills')).activeRevision, c);
  assert.equal((await store.readReleaseState('skills', v)).activeRevision, c);
  store.close();
});
// Scenario: Given two cold callers request the same version and the later check finishes first.
// Purpose: Both coordinator responses expose the accepted revision without persisting the stale candidate.
test('UnitT12_release冷別名協調器回傳較新版', async () => {
  for (const oldVersion of [undefined, '1.13.4']) {
    const store = createReleaseStore({ indexedDB: memoryIndexedDB() }), version = '1.13.4';
    const identity = { schemaVersion: '1.0.0', gameVersion: version, sourceCommit: 'b'.repeat(40), textBatch: 'batch' };
    const manifest = revision => ({ dataRevision: revision, gameVersion: version, source: { dataSchemaVersion: identity.schemaVersion, textBatch: identity.textBatch },
      files: [{ kind: 'skills-index', path: 'domains/skills-index.json' }, { kind: 'terms', path: 'domains/terms.json' }] });
    let releaseOld; const gate = new Promise(resolve => { releaseOld = resolve; }); let firstStarted;
    const entered = new Promise(resolve => { firstStarted = resolve; }); let count = 0;
    const loaderApi = {
      async fetchRelease() { if (++count === 1) { firstStarted(); await gate; return { manifest: manifest('a'.repeat(64)) }; } return { manifest: manifest('c'.repeat(64)) }; },
      async restoreRelease({ manifest: value }) { return { manifest: value }; },
      async fetchReleaseFile({ path }) { const document = path.endsWith('terms.json') ? { ...identity, category: 'terms', items: [] } : { gameVersion: version, category: 'skills-index', items: [] }; return { bytes: new TextEncoder().encode(JSON.stringify(document)), document }; },
      async verifyReleaseFile({ bytes }) { return { bytes, document: JSON.parse(new TextDecoder().decode(bytes)) }; }
    };
    const coordinator = createReleaseCoordinator({ store, loaderApi, fetchImpl: async () => {}, cryptoApi: webcrypto, clock: () => 10 });
    const old = coordinator.getReleaseIndex({ domain: 'skills', gameVersion: oldVersion });
    await entered;
    const newer = await coordinator.getReleaseIndex({ domain: 'skills', gameVersion: oldVersion ? undefined : version });
    releaseOld(); const result = await old;
    assert.equal(newer.dataRevision, 'c'.repeat(64)); assert.equal(result.status, 'ready'); assert.equal(result.dataRevision, newer.dataRevision);
    assert.equal(result.updateStatus, 'superseded'); assert.equal(await store.readManifest('a'.repeat(64)), null);
    store.close();
  }
});
// Scenario: Given a default scope and explicit scope resolve to the same game version.
// Purpose: A later activation updates both aliases so a fresh default page cannot receive an obsolete revision.
test('UnitT02_release預設與指定同版同步啟用', async () => {
  const store = createReleaseStore({ indexedDB: memoryIndexedDB() }), gameVersion = '1.13.4';
  const first = await store.beginReleaseCheck('skills', 1);
  await store.activateRelease({ domain: 'skills', checkToken: first, revision: 'a'.repeat(64), manifest: { gameVersion }, completedAt: 2 });
  const second = await store.beginReleaseCheck('skills', 3, gameVersion);
  await store.activateRelease({ domain: 'skills', gameVersion, checkToken: second, revision: 'b'.repeat(64), manifest: { gameVersion }, completedAt: 4 });
  assert.equal((await store.readReleaseState('skills')).activeRevision, 'b'.repeat(64));
  store.close();
});
// Scenario: Given concurrent checks for two distinct explicit game versions.
// Purpose: Both valid releases can activate regardless of completion order.
test('UnitT00_release不同指定版本可各自完成', async () => {
  const store = createReleaseStore({ indexedDB: memoryIndexedDB() });
  const old = await store.beginReleaseCheck('skills', 1, '1.13.4'), newer = await store.beginReleaseCheck('skills', 2, '1.14.0');
  await store.activateRelease({ domain: 'skills', gameVersion: '1.14.0', checkToken: newer, revision: 'b'.repeat(64), manifest: { gameVersion: '1.14.0' }, completedAt: 3 });
  await store.activateRelease({ domain: 'skills', gameVersion: '1.13.4', checkToken: old, revision: 'a'.repeat(64), manifest: { gameVersion: '1.13.4' }, completedAt: 4 });
  assert.equal((await store.readReleaseState('skills', '1.13.4')).activeRevision, 'a'.repeat(64));
  assert.equal((await store.readReleaseState('skills', '1.14.0')).activeRevision, 'b'.repeat(64));
  store.close();
});
// Scenario: two full versions arrive. Purpose: previous survives version switches; local digest detects byte corruption.
test('UnitT10_原子啟用保留previous並複驗損毀', async () => {
  const { store, indexedDB, db } = setup();
  assert.equal(DATABASE_NAME, 'darktide-w10-source-data-snapshots-v1');
  await commit(store, '1.14'); await commit(store, '1.14.1.2');
  assert.equal((await store.readSnapshot()).snapshot.identity.gameVersion, '1.14.1.2');
  assert.equal(db().maps.get('snapshots').size, 2); assert.equal(db().maps.get('staging').size, 0);
  const control = db().maps.get('control').get('source-data'); const row = db().maps.get('snapshots').get(control.activeKey);
  row.files.skills = new Uint8Array(Buffer.concat([row.files.skills, Buffer.from(' ')]));
  assert.equal((await store.readSnapshot()).source, 'previous');
  assert.equal((await store.readSnapshot()).snapshot.identity.gameVersion, '1.14');
  const previous = db().maps.get('snapshots').get(control.previousKey); previous.identity.textBatch = 'wrong';
  assert.equal(await store.readSnapshot(), null);
  assert.deepEqual([...indexedDB.databases.keys()], [DATABASE_NAME]); await store.cleanup(); store.close();
});
// Scenario: a newer generation wins while an old check is still downloading. Purpose: preserve CAS and staged isolation.
test('UnitT20_拒絕過期generation且不改active', async () => {
  const { store, db } = setup(); await commit(store, '1.14');
  const old = await store.beginCheck(); const newest = await store.beginCheck();
  await assert.rejects(store.commitSnapshot({ checkToken: old, snapshot: await snapshot('1.15') }), { code: 'STALE_CHECK' });
  assert.equal((await store.readSnapshot()).snapshot.identity.gameVersion, '1.14');
  await store.commitSnapshot({ checkToken: newest, snapshot: await snapshot('1.16') });
  assert.equal(await store.recordCheckSuccess({ checkToken: old, successAt: 1 }), false);
  assert.equal(db().maps.get('staging').size, 0); store.close();
});
// A full legacy fixture download includes one request for the authenticated weapon index.
const LEGACY_DOWNLOAD_REQUESTS = 12;

// Scenario: pointer identity is unchanged, then a new version is published. Purpose: skip files and preserve atomic previous.
test('InterT30_相同識別只抓current不同識別啟用整組', async () => {
  const { store, db } = setup(); const data = fixture('1.14'); const server = await localSource(data); let now = 100;
  const coordinator = createUpdateCoordinator({ store, fetchImpl: server.fetchImpl, cryptoApi: webcrypto, clock: () => now });
  try {
    assert.equal((await coordinator.getSnapshot()).updateStatus, 'updated'); assert.equal(server.requests.length, LEGACY_DOWNLOAD_REQUESTS);
    assert.equal((await coordinator.getSnapshot()).updateStatus, 'not-due'); assert.equal(server.requests.length, LEGACY_DOWNLOAD_REQUESTS);
    now += SUCCESS_INTERVAL_MS;
    assert.equal((await coordinator.getSnapshot()).updateStatus, 'unchanged'); assert.equal(server.requests.length, LEGACY_DOWNLOAD_REQUESTS + 1);
    Object.assign(data, fixture('1.15'));
    assert.equal((await coordinator.getSnapshot({ manual: true })).snapshot.identity.gameVersion, '1.15');
    assert.equal(server.requests.length, 2 * LEGACY_DOWNLOAD_REQUESTS + 1); assert.equal(db().maps.get('snapshots').size, 2);
    assert.equal(SUCCESS_INTERVAL_MS, 6 * 60 * 60 * 1000);
  } finally { await server.close(); store.close(); }
});
// Scenario: failures continue without a cache. Purpose: enforce all retry delays and keep original.
test('UnitT40_失敗退避依序且手動可略過等待', async () => {
  const { store } = setup(); let now = 100; let calls = 0;
  const coordinator = createUpdateCoordinator({ store, fetchImpl: async () => { calls++; throw new Error('offline'); }, cryptoApi: webcrypto, clock: () => now });
  for (const delay of [...DEFAULT_RETRY_DELAYS, DEFAULT_RETRY_DELAYS.at(-1)]) {
    assert.equal((await coordinator.getSnapshot()).source, 'original'); const state = await store.getUpdateState();
    assert.equal(state.nextRetryAt - now, delay); const previousCalls = calls;
    assert.equal((await coordinator.getSnapshot()).updateStatus, 'not-due'); assert.equal(calls, previousCalls);
    now = state.nextRetryAt;
  }
  const previousCalls = calls; await coordinator.getSnapshot({ manual: true }); assert.equal(calls, previousCalls + 1); store.close();
});
// Scenario: any fetch contract fails with an active cache. Purpose: keep active; no cache preserves original.
test('InterT50_各種下載失敗回退active或原文', async () => {
  for (const options of [{ error: true }, { status: 404 }, { mime: 'text/html' }, { body: () => ' '.repeat(65537) }]) {
    const { store } = setup(); const server = await localSource(fixture('1.15'), options);
    const coordinator = createUpdateCoordinator({ store, fetchImpl: server.fetchImpl, cryptoApi: webcrypto });
    try {
      assert.equal((await coordinator.getSnapshot()).source, 'original'); await commit(store, '1.14');
      const result = await coordinator.getSnapshot({ manual: true }); assert.equal(result.source, 'active'); assert.equal(result.identity.gameVersion, '1.14');
    } finally { await server.close(); store.close(); }
  }
});
// Scenario: concurrent requests overlap one check. Purpose: one download and inactive reads do not trigger fetch.
test('InterT60_合併inflight且inactive不抓取', async () => {
  const { store } = setup(); const server = await localSource();
  const coordinator = createUpdateCoordinator({ store, fetchImpl: server.fetchImpl, cryptoApi: webcrypto });
  try {
    assert.equal((await coordinator.getSnapshot({ active: false })).source, 'original'); assert.equal(server.requests.length, 0);
    const results = await Promise.all([coordinator.getSnapshot(), coordinator.getSnapshot({ manual: true }), coordinator.getSnapshot()]);
    assert.ok(results.every(x => x.status === 'ready')); assert.equal(server.requests.length, LEGACY_DOWNLOAD_REQUESTS); assert.equal(coordinator.inFlightCount(), 0);
  } finally { await server.close(); store.close(); }
});
// Scenario: activation transaction aborts after staging. Purpose: active/previous pointers and bytes stay atomic.
test('UnitT70_啟用交易失敗保留active並清除staging', async () => {
  const { store, db } = setup(); await commit(store, '1.14');
  const original = db().transaction;
  db().transaction = function(names, mode) {
    const tx = original.call(this, names, mode);
    if (Array.isArray(names) && names.includes('snapshots') && mode === 'readwrite') {
      const getStore = tx.objectStore.bind(tx);
      tx.objectStore = k => { const s = getStore(k); if (k === 'snapshots') s.put = () => { throw new Error('simulated disk full'); }; return s; };
    }
    return tx;
  };
  await assert.rejects(commit(store, '1.15'), error => error.code === 'IDB_TRANSACTION_FAILED' && error.cause.message === 'simulated disk full');
  assert.equal((await store.readSnapshot()).snapshot.identity.gameVersion, '1.14');
  assert.equal(db().maps.get('staging').size, 0); db().transaction = original; store.close();
});
// Scenario: transport hangs with and without active data. Purpose: timeout returns fallback rather than adopting any new bytes.
test('UnitT80_逾時依序回退active_previous_original', async () => {
  const { store, db } = setup(); const coordinator = createUpdateCoordinator({ store, fetchImpl: () => new Promise(() => {}), cryptoApi: webcrypto });
  const original = global.setTimeout; global.setTimeout = (fn, delay, ...args) => original(fn, delay === 30000 ? 5 : delay, ...args);
  try {
    assert.equal((await coordinator.getSnapshot({ manual: true })).source, 'original');
    await commit(store, '1.14'); await commit(store, '1.15');
    assert.equal((await coordinator.getSnapshot({ manual: true })).source, 'active');
    const control = db().maps.get('control').get('source-data'); db().maps.get('snapshots').get(control.activeKey).digest = 'bad';
    assert.equal((await coordinator.getSnapshot({ manual: true })).source, 'previous');
  } finally { global.setTimeout = original; store.close(); }
});
// Scenario: same game version gets a new source commit or text batch. Purpose: detect same-version publication changes.
test('InterT90_同版sourceCommit與textBatch改變會重新下載', async () => {
  const { store } = setup(); const data = fixture('1.14'); const server = await localSource(data);
  const coordinator = createUpdateCoordinator({ store, fetchImpl: server.fetchImpl, cryptoApi: webcrypto });
  try {
    await coordinator.getSnapshot(); let expected = LEGACY_DOWNLOAD_REQUESTS;
    for (const [field, value] of [['sourceCommit', 'a'.repeat(40)], ['textBatch', 'next-batch']]) {
      for (const document of Object.values(data)) document[field] = value;
      const result = await coordinator.getSnapshot({ manual: true }); expected += LEGACY_DOWNLOAD_REQUESTS;
      assert.equal(result.updateStatus, 'updated'); assert.equal(result.identity[field], value); assert.equal(server.requests.length, expected);
    }
  } finally { await server.close(); store.close(); }
});

// Scenario: a new version fails to download a skill or weapon shard, then the unchanged active identity is checked.
// Purpose: retain the previous active data and skip re-downloading parts for the same identity.
test('InterT55_技能或武器分片失敗保留active且相同識別只抓current', async () => {
  for (const weaponLayout of ['model', 'series']) {
    const { store } = setup(); await commit(store, '1.14');
    const data = fixture('1.15');
    data.skills.items.push({ ...data.skills.items[0], id: data.skills.items[0].id + '_second' });
    const { routes, shardPaths } = skillTransport(data, { weaponLayout });
    const failedPath = weaponLayout === 'series' ? Object.keys(routes).find(path => path.includes('/domains/weapons/')) : shardPaths[1];
    routes[failedPath] = { status: 404 };
    const server = await localSource(data, { routes });
    const coordinator = createUpdateCoordinator({ store, fetchImpl: server.fetchImpl, cryptoApi: webcrypto });
    try {
      const failed = await coordinator.getSnapshot({ manual: true });
      assert.equal(failed.updateStatus, 'failed');
      assert.equal(failed.source, 'active');
      assert.equal(failed.identity.gameVersion, '1.14');
      assert.ok(server.requests.some(({ url }) => url.endsWith(failedPath)));
      assert.ok(!server.requests.some(({ url }) => /\/source-data\/[^/]+\/weapons/.test(url)));
      Object.assign(data, fixture('1.14')); server.requests.length = 0;
      assert.equal((await coordinator.getSnapshot({ manual: true })).updateStatus, 'unchanged');
      assert.deepEqual(server.requests.map(({ url }) => new URL(url).pathname), ['/source-data/current.json']);
    } finally { await server.close(); store.close(); }
  }
});

// Scenario: two revisions share paths and one file is deleted. Purpose: isolate records and preserve bytes after reopening.
test('UnitT95_單檔依revision及路徑隔離並可重開', async () => {
  const { indexedDB } = setup(); const { createReleaseStore } = require('../../extension/shared/snapshot-store.js');
  const a = 'a'.repeat(64), b = 'b'.repeat(64); let store = createReleaseStore({ indexedDB });
  await store.writeManifest(a, { dataRevision: a, files: [{ path: 'domains/a.json' }] });
  await store.writeFile(a, 'domains/a.json', Uint8Array.of(1, 2));
  await store.writeFile(b, 'domains/a.json', Uint8Array.of(3));
  await store.writeFile(a, 'domains/b.json', Uint8Array.of(4));
  await store.deleteFile(a, 'domains/a.json'); store.close(); store = createReleaseStore({ indexedDB });
  assert.equal(await store.readFile(a, 'domains/a.json'), null);
  assert.deepEqual(await store.readFile(b, 'domains/a.json'), Uint8Array.of(3));
  assert.deepEqual(await store.readFile(a, 'domains/b.json'), Uint8Array.of(4));
  assert.equal((await store.readManifest(a)).dataRevision, a); assert.equal(await store.readManifest(b), null);
  await assert.rejects(store.writeFile(a, 'domains/../bad.json', Uint8Array.of(1)));
  await assert.rejects(store.readManifest('bad')); store.close();
});
// Scenario: a blocked open completes after a new connection, and another open fails then retries.
// Purpose: stale connections cannot replace a working handle; retries perform real store transactions.
test('UnitT96_晚到連線不覆蓋成功交易且失敗後可重試', async () => {
  const { createReleaseStore } = require('../../extension/shared/snapshot-store.js'); const requests = [];
  const indexedDB = { open() { const r = {}; requests.push(r); return r; } }; const store = createReleaseStore({ indexedDB });
  const revision = 'a'.repeat(64); let closed = 0; let transactions = 0;
  const handle = () => ({ close() { closed++; }, transaction() { transactions++; const tx = { objectStore() { return { get() { const req = {}; setImmediate(() => {req.result = {manifest:{dataRevision:revision}}; req.onsuccess(); tx.oncomplete();}); return req; } }; } }; return tx; } });
  const first = store.readManifest(revision); requests[0].onblocked(); await assert.rejects(first, {code:'IDB_BLOCKED'});
  let aborted = 0; requests[0].transaction = {abort() {aborted++;}}; requests[0].onupgradeneeded(); assert.equal(aborted, 1);
  const second = store.readManifest(revision); const active = handle(); requests[1].result = active; requests[1].onsuccess(); assert.equal((await second).dataRevision, revision);
  requests[0].result = handle(); requests[0].onsuccess(); assert.equal(closed, 1);
  assert.equal((await store.readManifest(revision)).dataRevision, revision); assert.equal(transactions, 2); assert.equal(requests.length, 2);
  store.close(); const failed = store.readManifest(revision); requests[2].onerror(); await assert.rejects(failed, {code:'IDB_UNAVAILABLE'});
  const retried = store.readManifest(revision); requests[3].result = handle(); requests[3].onsuccess(); assert.equal((await retried).dataRevision, revision); assert.equal(transactions, 3); store.close();
});
// Scenario: the browser forcibly closes a handle, then an old close event arrives after reconnection.
// Purpose: reopen after forced closure without discarding the current connection when an old event arrives.
test('UnitT97_強制關閉後重連且過期close不清除新連線', async () => {
  const { createReleaseStore } = require('../../extension/shared/snapshot-store.js'); const requests = [];
  const indexedDB = { open() { const request = {}; requests.push(request); return request; } }; const store = createReleaseStore({indexedDB});
  const revision = 'b'.repeat(64); let transactions = 0;
  const handle = () => ({ close() {}, transaction() { transactions++; const tx = { objectStore() { return { get() { const req = {}; setImmediate(() => {req.result = {manifest:{dataRevision:revision}}; req.onsuccess(); tx.oncomplete();}); return req; } }; } }; return tx; } });
  const first = store.readManifest(revision); const old = handle(); requests[0].result = old; requests[0].onsuccess(); assert.equal((await first).dataRevision, revision);
  old.onclose(); const second = store.readManifest(revision); assert.equal(requests.length, 2); const current = handle(); requests[1].result = current; requests[1].onsuccess(); assert.equal((await second).dataRevision, revision);
  old.onclose(); const finalRead = store.readManifest(revision); assert.equal(requests.length, 2); assert.equal((await finalRead).dataRevision, revision); assert.equal(transactions, 3); store.close();
});
