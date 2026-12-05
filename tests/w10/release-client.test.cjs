const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash, webcrypto } = require('node:crypto');
const { fixture } = require('../helpers/source-data-fixture.cjs');
const { skillTransport } = require('../helpers/source-data-server.cjs');
const { createReleaseClient } = require('../../extension/shared/client.js');

function setup() {
  const data = fixture(), encode = x => JSON.stringify(x, null, 2) + '\n';
  const hash = x => createHash('sha256').update(x).digest('hex');
  const web = skillTransport(data, { editManifest(m) { m.source = { repository: 'SyuanTsai/DarkTide-Source-Data', commit: 'a'.repeat(40), dataSchemaVersion: data.terms.schemaVersion, textBatch: data.terms.textBatch }; m.files.sort((a,b) => a.path.localeCompare(b.path)); } });
  const manifest = JSON.parse(web.routes[web.manifestPath].body); delete manifest.dataRevision;
  const terms = encode(data.terms);
  manifest.files.push({ kind:'terms', path:'domains/terms.json', sizeBytes:Buffer.byteLength(terms), sha256:hash(terms), dependencies:[] });
  manifest.files.sort((a,b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  manifest.dataRevision = hash(encode(manifest));
  const oldBase = web.manifestPath.slice(0, -'manifest.json'.length), files = {};
  for (const [url, value] of Object.entries(web.routes)) if (url.startsWith(oldBase) && url !== web.manifestPath) files[url.slice(oldBase.length)] = value.body;
  files['domains/terms.json'] = terms;
  const calls = [], failures = new Map();
  const runtime = { async sendMessage(message) {
    calls.push(message);
    if (message.type === 'W10_GET_RELEASE_INDEX') return {ok:true,result:{status:'ready',updateStatus:'updated',dataRevision:manifest.dataRevision,manifest,files:['domains/skills-index.json','domains/terms.json'].map(path => ({path,bytes:Buffer.from(files[path]).toString('base64')}))}};
    if (failures.has(message.path)) return {ok:false,error:{code:failures.get(message.path)}};
    return {ok:true,dataRevision:manifest.dataRevision,path:message.path,bytes:Buffer.from(files[message.path]).toString('base64')};
  } };
  return { manifest, files, calls, failures, runtime };
}

// Scenario: Given a verified index and terms, a document requests the same detail concurrently.
// Purpose: Pin independently verified release identity and deduplicate reads.
test('UnitT10_驗證索引並合併同頁明細請求', async () => {
  const f = setup(), client = createReleaseClient({runtime:f.runtime,cryptoApi:webcrypto});
  const result = await client.initialize('skills');
  assert.equal(result.status,'ready'); assert.equal(result.dataRevision,f.manifest.dataRevision);
  assert.equal(result.identity.sourceCommit,fixture().terms.sourceCommit);
  const path = f.manifest.files.find(row => row.kind === 'skill').path;
  const [a,b] = await Promise.all([client.getFile(path),client.getFile(path)]);
  assert.deepEqual(a,b); assert.equal(f.calls.filter(x => x.path === path).length,1);
});

// Scenario: Given a pinned release, a detail returns 404 and another transiently fails.
// Purpose: Cache only 404 for this page, preserving error codes and retries.
test('UnitT20_固定版本只記住404其他錯誤可重試', async () => {
  const f = setup(), client = createReleaseClient({runtime:f.runtime,cryptoApi:webcrypto});
  await client.initialize('skills'); const path = f.manifest.files.find(row => row.kind === 'skill').path;
  f.failures.set(path,'RELEASE_FILE_NOT_FOUND');
  await assert.rejects(client.getFile(path),{code:'RELEASE_FILE_NOT_FOUND'});
  await assert.rejects(client.getFile(path),{code:'RELEASE_FILE_NOT_FOUND'});
  assert.equal(f.calls.filter(x => x.path === path).length,1);
  const next = createReleaseClient({runtime:f.runtime,cryptoApi:webcrypto}); await next.initialize('skills');
  f.failures.set(path,'TEMPORARY'); await assert.rejects(next.getFile(path),{code:'TEMPORARY'});
  f.failures.delete(path); await next.getFile(path);
  assert.equal(f.calls.filter(x => x.path === path).length,3);
});
// Scenario: Given a production release-only worker, old snapshot messages and new release messages arrive.
// Purpose: Prevent the retired whole-package protocol from remaining reachable.
test('UnitT30_正式worker僅接受新版release訊息', async () => {
  const worker = require('../../extension/shared/service-worker.js');
  const sender = { id:'ext',origin:'https://darktide.gameslantern.com',url:'https://darktide.gameslantern.com/abilities',frameId:0,tab:{id:1} };
  const handler = worker.createMessageHandler({runtime:{id:'ext'},releaseCoordinator:{async getReleaseIndex(){return {status:'original',files:[]};},async getReleaseFile(){throw Object.assign(new Error('missing'),{code:'RELEASE_FILE_NOT_FOUND'});}}});
  const send = x => new Promise(resolve => handler(x,sender,resolve));
  assert.equal((await send({type:'W10_GET_SNAPSHOT'})).error.code,'INVALID_MESSAGE');
  assert.equal((await send({type:'W10_GET_RELEASE_INDEX',domain:'skills'})).ok,true);
  assert.equal((await send({type:'W10_GET_RELEASE_FILE',dataRevision:'a'.repeat(64),path:'domains/skills/a.json'})).error.code,'RELEASE_FILE_NOT_FOUND');
});
// Scenario: Given forged transferred terms bytes on the initial response, then a correct retry.
// Purpose: Reject unverified data and leave an unpinned page able to recover.
test('UnitT40_竄改初始化內容失敗後可重試', async () => {
  const f = setup(), send = f.runtime.sendMessage; let corrupt = true;
  f.runtime.sendMessage = async message => { const result = await send(message); if (corrupt && message.type === 'W10_GET_RELEASE_INDEX') result.result.files[1].bytes = Buffer.from('{}').toString('base64'); return result; };
  const client = createReleaseClient({runtime:f.runtime,cryptoApi:webcrypto});
  assert.equal((await client.initialize('skills')).status,'original'); corrupt = false;
  assert.equal((await client.initialize('skills')).status,'ready');
});
// Scenario: Given skills pinned on the page, initialize another domain after the worker might have changed.
// Purpose: Request its index by the pinned revision without asking for a new release.
test('UnitT50_跨領域沿用已固定版本', async () => {
  const f = setup(), client = createReleaseClient({runtime:f.runtime,cryptoApi:webcrypto});
  const skills = await client.initialize('skills'), weapons = await client.initialize('weapons');
  assert.equal(weapons.status,'ready'); assert.equal(weapons.dataRevision,skills.dataRevision);
  assert.equal(weapons.index.category,'weapons-index');
  assert.equal(f.calls.filter(x => x.type === 'W10_GET_RELEASE_INDEX').length,1);
  assert.equal(f.calls.find(x => x.path === 'domains/weapons-index.json').dataRevision,skills.dataRevision);
});
// Scenario: Given a page initialization, caller options attempt to replace protocol fields or add unknown fields.
// Purpose: Enforce the fixed message boundary and prevent requesting another domain.
test('UnitT60_拒絕注入protocol欄位及未知選項', async () => {
 const f=setup(),client=createReleaseClient({runtime:f.runtime,cryptoApi:webcrypto});
 await assert.rejects(client.initialize('skills',{type:'W10_GET_SNAPSHOT'}),TypeError);
 await assert.rejects(client.initialize('skills',{domain:'weapons'}),TypeError);
 await assert.rejects(client.initialize('skills',{unexpected:true}),TypeError);
 assert.equal(f.calls.length,0);
});
// Scenario: Given a pinned game version, a caller asks for a different game version or undeclared file.
// Purpose: Fail closed without issuing worker requests or substituting data from another release.
test('UnitT70_拒絕不同版本及未宣告路徑', async () => {
 const f=setup(),client=createReleaseClient({runtime:f.runtime,cryptoApi:webcrypto});
 const first=await client.initialize('skills'); assert.equal(first.status,'ready'); const before=f.calls.length;
 assert.equal((await client.initialize('skills',{gameVersion:'9.9.9'})).status,'original');
 await assert.rejects(client.getFile('domains/skills/not-declared.json'),{code:'INVALID_PATH'});
 assert.equal(f.calls.length,before);
});
