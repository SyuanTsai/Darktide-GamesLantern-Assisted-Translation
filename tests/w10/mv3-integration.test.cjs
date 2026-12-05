const test = require('node:test'); const assert = require('node:assert/strict'); const path = require('node:path');
const { loadRuntime, createPrivateProfileRoot, removePrivateProfileRoot } = require('./browser-runtime.cjs');
const { buildDevExtension } = require('../../scripts/shared/build-dev-extension.cjs');
// Scenario: Given the production release coordinator and fixture transport in an unpacked MV3 worker, restart with the same profile.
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
  manifest.files.push({ kind: 'skill', path: 'domains/skills/missing.json', sizeBytes: 2, sha256: hash('{}'), dependencies: [] });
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
  const anchor = '      fetchImpl: root.fetch.bind(root)';
  assert.equal(source.split(anchor).length, 2);
  source = source.replace(anchor, `      fetchImpl: async url => {
    const routes = ${JSON.stringify(routes)}, body = routes[new URL(url).pathname];
    const response = new Response(body, { status: body === undefined ? 404 : 200, headers: { 'content-type': 'application/json' } });
    return { status: response.status, ok: response.ok, redirected: false, url, headers: response.headers, body: response.body };
  }`);
  fs.writeFileSync(workerPath, source);
  const launch = () => runtime.playwright.chromium.launchPersistentContext(profile, { executablePath: runtime.executablePath, headless: true,
    args: ['--disable-extensions-except=' + built.extensionPath, '--load-extension=' + built.extensionPath] });
  let context;
  try {
    context = await launch(); let worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
    let page = await context.newPage(); await page.goto(worker.url().replace('/shared/service-worker.js', '/w10-harness.html'));
    const first = await page.evaluate(async () => { const c = W10SharedClient.createReleaseClient(); const result = await c.initialize('skills'); return {status:result.status,dataRevision:result.dataRevision}; });
    assert.equal(first.status, 'ready'); assert.equal(first.dataRevision, manifest.dataRevision);
    await context.close(); context = await launch(); worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
    page = await context.newPage(); await page.goto(worker.url().replace('/shared/service-worker.js', '/w10-harness.html'));
    const detailPath = manifest.files.find(row => row.kind === 'skill' && !row.path.endsWith('/missing.json')).path;
    const response = await page.evaluate(async ({ detailPath }) => {
      const client = W10SharedClient.createReleaseClient(); const state = await client.initialize('skills', {active:false});
      const errors = []; for (let i=0;i<2;i++) try { await client.getFile('domains/skills/missing.json'); } catch (e) { errors.push(e.code); }
      const detail = await client.getFile(detailPath); return {status:state.status,revision:state.dataRevision,errors,category:detail.category};
    }, { detailPath });
    assert.equal(response.status, 'ready'); assert.equal(response.revision, manifest.dataRevision);
    assert.deepEqual(response.errors, ['RELEASE_FILE_NOT_FOUND','RELEASE_FILE_NOT_FOUND']); assert.equal(response.category, 'skills');
  } finally { if (context) await context.close(); removePrivateProfileRoot(profile); }
});
