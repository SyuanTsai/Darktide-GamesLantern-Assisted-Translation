const test = require('node:test'); const assert = require('node:assert/strict');
const fs = require('node:fs'); const path = require('node:path'); const http = require('node:http');
const { loadRuntime } = require('./browser-runtime.cjs');
const { fixture11 } = require('../helpers/source-data-fixture-11.cjs'); const examples = require('../fixtures/damage-profiles-examples.json');
const { raw } = require('../helpers/source-data-server.cjs'); const { fixture } = require('../helpers/source-data-fixture.cjs');
// Scenario: Given overlapping default/explicit checks and multiple active domains in native IndexedDB.
// Purpose: Confirm atomic stale rejection, cross-domain retention, and pruning on the last replacement.
test('InterT05_ChromiumRelease原子啟用與跨域清理', async t => {
  let runtime; try { runtime = loadRuntime(); } catch (e) { t.skip(e.message); return; }
  const server = http.createServer((req, res) => {
    if (req.url === '/') { res.writeHead(200, { 'content-type': 'text/html' }); res.end('<!doctype html>'); return; }
    const name = req.url.slice(1);
    if (!['source-data-contract.js', 'loader.js', 'snapshot-store.js'].includes(name)) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'content-type': 'text/javascript' }); res.end(fs.readFileSync(path.join(__dirname, '../../extension/shared', name)));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); let browser;
  try {
    browser = await runtime.playwright.chromium.launch({ executablePath: runtime.executablePath, headless: true });
    const context = await browser.newContext(); await context.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
    const page = await context.newPage(); await page.goto('http://127.0.0.1:' + server.address().port);
    for (const file of ['source-data-contract.js', 'loader.js', 'snapshot-store.js']) await page.addScriptTag({ url: '/' + file });
    const result = await page.evaluate(async () => {
      const store = W10SharedSnapshotStore.createReleaseStore(), a = 'a'.repeat(64), b = 'b'.repeat(64), gameVersion = '1.13.4';
      async function activate(domain, revision) { const checkToken = await store.beginReleaseCheck(domain, 1); await store.activateRelease({ domain, checkToken, revision, manifest: { gameVersion }, completedAt: 2, files: [{ path: 'domains/a.json', bytes: Uint8Array.of(1) }] }); }
      await activate('skills', a); await activate('weapons', a);
      const old = await store.beginReleaseCheck('skills', 3), newer = await store.beginReleaseCheck('skills', 4, gameVersion);
      await store.activateRelease({ domain: 'skills', gameVersion, checkToken: newer, revision: b, manifest: { gameVersion }, completedAt: 5 });
      let stale; try { await store.activateRelease({ domain: 'skills', checkToken: old, revision: a, manifest: { gameVersion }, completedAt: 6 }); } catch (e) { stale = e.code; }
      const before = !!await store.readFile(a, 'domains/a.json');
      await activate('weapons', b);
      const after = await store.readFile(a, 'domains/a.json'), manifestRetained = !!await store.readManifest(a);
      const restored = await store.writeActiveFile(a, 'domains/a.json', Uint8Array.of(1));
      const coldOld = await store.beginReleaseCheck('blessings', 7), coldNew = await store.beginReleaseCheck('blessings', 8, gameVersion);
      const c = 'c'.repeat(64), d = 'd'.repeat(64);
      await store.activateRelease({ domain: 'blessings', gameVersion, checkToken: coldNew, revision: c, manifest: { gameVersion, dataRevision: c }, completedAt: 9 });
      const adopted = await store.activateRelease({ domain: 'blessings', checkToken: coldOld, revision: d, manifest: { gameVersion, dataRevision: d }, completedAt: 10 });
      const adoptedRevision = (await store.readReleaseState('blessings')).activeRevision, discarded = await store.readManifest(d);
      store.close(); return { stale, before, after, manifestRetained, restored, adopted, adoptedRevision, discarded };
    });
    assert.deepEqual(result, { stale: 'STALE_CHECK', before: true, after: null, manifestRetained: true, restored: false,
      adopted: { status: 'superseded', dataRevision: 'c'.repeat(64) }, adoptedRevision: 'c'.repeat(64), discarded: null });
  } finally { if (browser) await browser.close(); await new Promise(resolve => server.close(resolve)); }
});
// Scenario: real browser persists versions and reopens the store. Purpose: verify native IDB transaction lifetime and corruption fallback.
test('InterT10_ChromiumIndexedDB原子啟用重開與回退', async t => {
  let runtime; try { runtime = loadRuntime(); } catch (e) { t.skip(e.message); return; }
  const server = http.createServer((req,res) => {
    if (req.url === '/') { res.writeHead(200, {'content-type':'text/html'}); res.end('<!doctype html><title>W10 本機測試</title>'); return; }
    const name = req.url.slice(1); if (!['source-data-contract.js','loader.js','snapshot-store.js'].includes(name)) {res.writeHead(404);res.end();return;}
    res.writeHead(200, {'content-type':'text/javascript'}); res.end(fs.readFileSync(path.join(__dirname,'../../extension/shared',name)));
  });
  await new Promise(r => server.listen(0,'127.0.0.1',r)); let browser;
  try {
    browser = await runtime.playwright.chromium.launch({ executablePath: runtime.executablePath, headless: true });
    const context = await browser.newContext(); await context.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
    const page = await context.newPage(); await page.goto('http://127.0.0.1:' + server.address().port);
    for (const file of ['source-data-contract.js','loader.js','snapshot-store.js']) await page.addScriptTag({url:'/' + file});
    const encoded = version => { const data = fixture11(); for (const d of Object.values(data)) d.gameVersion = version; data.current.path = 'data/' + version; data.current.versions = [version]; data.weapons.items[0].values.damageProfiles = structuredClone(examples[1].values.damageProfiles); const r = raw(data); return {currentBytes:[...r.currentBytes],files:Object.fromEntries(Object.entries(r.files).map(([k,b])=>[k,[...b]]))}; };
    const result = await page.evaluate(async packs => {
      const api = W10SharedSnapshotStore; let store = api.createSnapshotStore();
      for (const p of packs) await store.commitSnapshot({checkToken:await store.beginCheck(), snapshot:{currentBytes:Uint8Array.from(p.currentBytes), files:Object.fromEntries(Object.entries(p.files).map(([k,b])=>[k,Uint8Array.from(b)]))}});
      const active = await store.readSnapshot(); const old = await store.beginCheck(); const fresh = await store.beginCheck(); let stale;
      try { await store.commitSnapshot({checkToken:old,snapshot:active.snapshot}); } catch(e) {stale=e.code;}
      store.close(); store = api.createSnapshotStore(); const reopened = await store.readSnapshot();
      const db = await new Promise((resolve,reject) => {const r=indexedDB.open(api.DATABASE_NAME);r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});
      await new Promise((resolve,reject) => {const tx=db.transaction(['control','snapshots'],'readwrite');tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);
        const r=tx.objectStore('control').get('source-data');r.onsuccess=()=>{const key=r.result.activeKey;const get=tx.objectStore('snapshots').get(key);get.onsuccess=()=>{const row=get.result;row.digest='0'.repeat(64);tx.objectStore('snapshots').put(row);};};});
      const fallback=await store.readSnapshot(); await store.cleanup(); store.close(); db.close();
      return {active:active.snapshot.identity.gameVersion,reopened:reopened.snapshot.identity.gameVersion,fallback:fallback.source,version:fallback.snapshot.identity.gameVersion,stale, profiles:reopened.snapshot.documents.weapons.items[0].values.damageProfiles};
    }, [encoded('1.14'), encoded('1.14.1.2')]);
    assert.deepEqual(result,{active:'1.14.1.2',reopened:'1.14.1.2',fallback:'previous',version:'1.14',stale:'STALE_CHECK',profiles:examples[1].values.damageProfiles});
  } finally { if(browser) await browser.close(); await new Promise(r=>server.close(r)); }
});

// Scenario: a native v1 database contains an old snapshot before v2 opens. Purpose: upgrade atomically discards legacy stores and persists v2 files.
test('InterT20_Chromium升版丟棄舊快照並重開單檔', async t => {
  let runtime; try { runtime = loadRuntime(); } catch (e) { t.skip(e.message); return; }
  const server = http.createServer((req, res) => { if (req.url === '/') { res.end('<!doctype html>'); return; } const name = req.url.slice(1); if (!['source-data-contract.js', 'loader.js', 'snapshot-store.js'].includes(name)) { res.writeHead(404); res.end(); return; } res.setHeader('content-type', 'text/javascript'); res.end(fs.readFileSync(path.join(__dirname, '../../extension/shared', name))); });
  await new Promise(r => server.listen(0, '127.0.0.1', r)); let browser;
  try {
    browser = await runtime.playwright.chromium.launch({ executablePath: runtime.executablePath, headless: true });
    const context = await browser.newContext(); await context.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
    const page = await context.newPage(); await page.goto('http://127.0.0.1:' + server.address().port);
    for (const file of ['source-data-contract.js','loader.js','snapshot-store.js']) await page.addScriptTag({url:'/' + file});
    const result = await page.evaluate(async () => {
      const api = W10SharedSnapshotStore; const rev = 'a'.repeat(64);
      const old = await new Promise((resolve, reject) => { const r = indexedDB.open(api.DATABASE_NAME, 1); r.onupgradeneeded = () => { for (const [name, keyPath] of [['snapshots','snapshotKey'], ['staging','stageKey'], ['control','id']]) r.result.createObjectStore(name, {keyPath}); }; r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
      await new Promise((resolve, reject) => { const tx = old.transaction(['snapshots','staging','control'], 'readwrite'); tx.objectStore('snapshots').put({ snapshotKey:'old', bytes:Uint8Array.of(9) }); tx.objectStore('staging').put({stageKey:'old'}); tx.objectStore('control').put({id:'source-data', activeKey:'old'}); tx.oncomplete = resolve; tx.onabort = () => reject(tx.error); }); old.close();
      let store = api.createReleaseStore(); await store.writeManifest(rev, {dataRevision:rev}); await store.writeFile(rev, 'domains/a.json', Uint8Array.of(7)); store.close();
      store = api.createReleaseStore(); const value = [...await store.readFile(rev, 'domains/a.json')]; const manifest = await store.readManifest(rev); store.close();
      const db = await new Promise((resolve, reject) => {const r=indexedDB.open(api.DATABASE_NAME);r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);}); const names=[...db.objectStoreNames]; const version=db.version; db.close(); return {names, version, value, revision:manifest.dataRevision};
    });
    assert.deepEqual(result, { names:['releaseFiles','releaseManifests'], version:2, value:[7], revision:'a'.repeat(64) });
  } finally { if (browser) await browser.close(); await new Promise(r => server.close(r)); }
});
