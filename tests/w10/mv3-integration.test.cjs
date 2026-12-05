const test = require('node:test'); const assert = require('node:assert/strict'); const path = require('node:path');
const { loadRuntime, createPrivateProfileRoot, removePrivateProfileRoot } = require('./browser-runtime.cjs');
const { fixture11 } = require('../helpers/source-data-fixture-11.cjs'); const examples = require('../fixtures/damage-profiles-examples.json');
const { snapshotRoutes, seedDownloadedSnapshot } = require('../helpers/source-data-browser.cjs');
const { buildDevExtension } = require('../../scripts/shared/build-dev-extension.cjs');
// Scenario: Given a test-injected release coordinator in an unpacked MV3 worker, restart the browser with the same profile.
// Purpose: Exercise real runtime messages and revision/file recovery from native IndexedDB.
test('InterT20_MV3單檔訊息與重啟固定版本', async t => {
  let runtime; try { runtime = loadRuntime(); } catch (e) { t.skip(e.message); return; }
  const fs = require('node:fs'), { createHash } = require('node:crypto');
  const { fixture } = require('../helpers/source-data-fixture.cjs'), { skillTransport } = require('../helpers/source-data-server.cjs');
  const data = fixture(), hash = value => createHash('sha256').update(value).digest('hex');
  const encode = value => JSON.stringify(value, null, 2) + '\n';
  const web = skillTransport(data, { editManifest(m) { m.source = { repository: 'SyuanTsai/DarkTide-Source-Data', commit: 'a'.repeat(40), dataSchemaVersion: data.terms.schemaVersion, textBatch: data.terms.textBatch }; m.files.sort((a,b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0); } });
  const oldBase = web.manifestPath.slice(0, -'manifest.json'.length), manifest = JSON.parse(web.routes[web.manifestPath].body);
  delete manifest.dataRevision;
  const terms = encode(data.terms);
  manifest.files.push({ kind: 'terms', path: 'domains/terms.json', sizeBytes: Buffer.byteLength(terms), sha256: hash(terms), dependencies: [] });
  manifest.files.sort((a,b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  manifest.dataRevision = hash(encode(manifest));
  const base = '/data/' + manifest.dataRevision + '/', routes = {};
  for (const [url, route] of Object.entries(web.routes)) if (url.startsWith(oldBase) && url !== web.manifestPath) routes[base + url.slice(oldBase.length)] = route.body;
  routes[base + 'domains/terms.json'] = terms; const manifestBody = encode(manifest); routes[base + 'manifest.json'] = manifestBody;
  routes['/version.json'] = encode({ schema_version: 3, game_version: manifest.gameVersion, data_revision: manifest.dataRevision,
    game_releases: [{ game_version: manifest.gameVersion, data_revision: manifest.dataRevision, manifest_path: base + 'manifest.json', manifest_sha256: hash(manifestBody) }] });
  const built = buildDevExtension({ includeTestHarness: true }), profile = createPrivateProfileRoot();
  const workerPath = path.join(built.extensionPath, 'shared', 'service-worker.js');
  let source = fs.readFileSync(workerPath, 'utf8');
  const anchor = '      coordinator\n    }));';
  assert.equal(source.split(anchor).length, 2);
  source = source.replace(anchor, `      coordinator,
      releaseCoordinator: root.W10SharedUpdateCoordinator.createReleaseCoordinator({
        store: root.W10SharedSnapshotStore.createReleaseStore(), fetchImpl: async url => {
          const routes = ${JSON.stringify(routes)}, body = routes[new URL(url).pathname];
          const response = new Response(body, { status: body === undefined ? 404 : 200, headers: { 'content-type': 'application/json' } });
          return { status: response.status, ok: response.ok, redirected: false, url, headers: response.headers, body: response.body };
        }
      })
    }));`);
  fs.writeFileSync(workerPath, source);
  const launch = () => runtime.playwright.chromium.launchPersistentContext(profile, { executablePath: runtime.executablePath, headless: true,
    args: ['--disable-extensions-except=' + built.extensionPath, '--load-extension=' + built.extensionPath] });
  let context;
  try {
    context = await launch(); let worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
    let page = await context.newPage(); await page.goto(worker.url().replace('/shared/service-worker.js', '/w10-harness.html'));
    const first = await page.evaluate(() => chrome.runtime.sendMessage({ type: 'W10_GET_RELEASE_INDEX', domain: 'skills' }));
    assert.equal(first.ok, true); assert.equal(first.result.dataRevision, manifest.dataRevision);
    await context.close(); context = await launch(); worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
    page = await context.newPage(); await page.goto(worker.url().replace('/shared/service-worker.js', '/w10-harness.html'));
    const detailPath = manifest.files.find(row => row.kind === 'skill').path;
    const response = await page.evaluate(({ revision, detailPath }) => chrome.runtime.sendMessage({ type: 'W10_GET_RELEASE_FILE', dataRevision: revision, path: detailPath }), { revision: manifest.dataRevision, detailPath });
    assert.equal(response.ok, true); assert.equal(response.dataRevision, manifest.dataRevision); assert.equal(response.path, detailPath); assert.ok(response.bytes);
  } finally { if (context) await context.close(); removePrivateProfileRoot(profile); }
});
// Scenario: an unpacked worker serves a new-format fixture to its own extension page.
// Purpose: native MV3 messaging, base64 and client revalidation work without public network access.
test('InterT10_MV3新格式訊息與client複驗', async t => {
  let runtime; try {runtime=loadRuntime();} catch(e) {t.skip(e.message);return;}
  const built=buildDevExtension({includeTestHarness:true}); const profile=path.join(built.outputRoot,'profile'); let context;
  try {
    context=await runtime.playwright.chromium.launchPersistentContext(profile,{executablePath:runtime.executablePath,headless:true,
      args:['--disable-extensions-except='+built.extensionPath,'--load-extension='+built.extensionPath]});
    let worker=context.serviceWorkers()[0]; if(!worker) worker=await context.waitForEvent('serviceworker');
    const extensionBase=worker.url().replace('/shared/service-worker.js','/');
    await context.route('**/*',route=>route.request().url().startsWith(extensionBase)?route.continue():route.abort());
    // Seed via the real store so the original boot coordinator can serve inactive without fetching.
    const data = fixture11(); data.weapons.items[0].values.damageProfiles = structuredClone(examples[1].values.damageProfiles);
    await worker.evaluate(seedDownloadedSnapshot, snapshotRoutes(data));
    const page=await context.newPage(); await page.goto(worker.url().replace('/shared/service-worker.js','/w10-harness.html'));
    const result=await page.evaluate(async()=>{const client=W10SharedClient.createW10Client();const x=await client.initialize({active:false});return {status:x.status,source:x.source,identity:x.identity,files:Object.keys(x.snapshot.files),profiles:x.snapshot.documents.weapons.items[0].values.damageProfiles};});
    assert.equal(result.status,'ready');assert.equal(result.identity.gameVersion,data.current.gameVersion);assert.equal(result.files.length,4); assert.deepEqual(result.profiles, examples[1].values.damageProfiles);
  } finally {if(context) await context.close();}
});
