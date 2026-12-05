'use strict';
// Offline spec2 acceptance evidence. All output paths and raw-data inputs are
// explicit and outside the worktree; this script never fetches website content.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { performance } = require('node:perf_hooks');
const { spawnSync } = require('node:child_process');
const { audit, surface, harness, root, source } = require('../../tests/helpers/build-tooltip.cjs');
const { settle, page } = require('../../tests/helpers/tooltip-page.cjs');
const loader = require('../../extension/shared/loader.js');
const presentation = require('../../extension/shared/presentation.js');
const { createProductionDatasetResolver } = require('../../extension/shared/production-dataset.js');
const { createMessageHandler } = require('../../extension/shared/service-worker.js');
const { createW10Client } = require('../../extension/shared/client.js');
const stats = values => ({ samples:values.length, min:Math.min(...values), mean:values.reduce((a,b)=>a+b,0)/values.length,
  max:Math.max(...values) });
async function races() {
  const rows = [];
  for (const mode of ['replace','disappear','preload','failure']) {
    const p = page({ empty:mode === 'preload', failed:mode === 'failure' });
    try {
      await settle(); const loadsBeforeTooltip = p.loads();
      let b = p;
      if (mode === 'replace') b = p.replace();
      if (mode === 'disappear') p.anchor.remove();
      p.gate.resolve(); await p.entry.startPromise; await settle();
      const firstState = p.entry.controller.getState(), firstText = p.text();
      if (mode === 'preload') p.parent.append(p.anchor);
      if (mode === 'disappear') b = p.replace();
      p.enable(); await settle(); await p.entry.controller.scan();
      rows.push({ mode, loadsBeforeTooltip, firstState, firstText, afterEnable:p.entry.controller.getState(),
        afterText:p.text(), translated:/[\u3400-\u9fff]/.test(b.nameElement.textContent) });
    } finally { p.gate.resolve(); p.entry.dispose(); }
  }
  return rows;
}
async function measure(snapshot, baselineRoot) {
  const modelTimes = [];
  for (let i = 0; i < 5; i++) {
    const resolver = createProductionDatasetResolver({ loadSnapshot:async () => ({ status:'ready', snapshot, identity:snapshot.identity }) });
    const at = performance.now(); resolver.getViewModels(snapshot); modelTimes.push(performance.now() - at);
  }
  const outputs = { modelBuild:stats(modelTimes) };
  for (const [name, apiRoot] of [['before',baselineRoot],['after',root]]) {
    const scans = [], applies = [], s = surface(), parent = s.anchor.parentElement;
    const base = harness(s, apiRoot, snapshot); base.controller.dispose();
    const h = harness(s, apiRoot, snapshot, { adapter:{ ...base.adapter, applySkill(...args) {
      const at = performance.now(); const record = base.adapter.applySkill(...args); applies.push(performance.now() - at); return record;
    } } });
    try {
      await h.controller.start();
      for (let i = 0; i < 30; i++) {
        const next = surface(i % 2); parent.replaceChildren(next.anchor);
        const at = performance.now(); await h.controller.scan(); scans.push(performance.now() - at);
        assert.match(next.nameElement.textContent, /[\u3400-\u9fff]/);
      }
    } finally { h.controller.dispose(); }
    outputs[name] = { scan:stats(scans), apply:stats(applies) };
  }
  return outputs;
}
async function transport(rawDirectory) {
  const raw = { currentBytes:fs.readFileSync(path.join(rawDirectory, 'current-bytes.bin')),
    files:Object.fromEntries(loader.CATEGORIES.map(k => [k,fs.readFileSync(path.join(rawDirectory, k+'-bytes.bin'))])) };
  const snapshot = await loader.verifyStoredSnapshot(raw);
  assert.deepEqual(snapshot.identity, source.identity);
  assert.deepEqual(snapshot.documents.skills.items.map(i=>[i.id,i.name,i.official,i.values.params]),
    source.documents.skills.items.map(i=>[i.id,i.name,i.official,i.values.params]));
  const result = { status:'ready', source:'active', identity:snapshot.identity, snapshot };
  const handler = createMessageHandler({ runtime:{ id:'test-extension' }, coordinator:{ getSnapshot:async () => result } });
  const sender = { id:'test-extension', origin:'https://darktide.gameslantern.com',
    url:'https://darktide.gameslantern.com/build-editor', frameId:0, tab:{ id:1 } };
  let verification = 0, worker = 0, requests = 0;
  const client = createW10Client({ runtime:{ async sendMessage(message) {
    const at = performance.now(); requests++;
    const response = await new Promise(resolve => handler(message, sender, resolve)); worker += performance.now() - at; return response;
  } }, loader:{ ...loader, async verifyStoredSnapshot(value) {
    const at = performance.now(); const valueSnapshot = await loader.verifyStoredSnapshot(value);
    verification += performance.now() - at; return valueSnapshot;
  } } });
  const at = performance.now(), loaded = await client.initialize(), total = performance.now() - at;
  assert.equal(loaded.status, 'ready');
  return { snapshot:loaded.snapshot, timings:{ bytes:raw.currentBytes.length + Object.values(raw.files).reduce((n,b)=>n+b.length,0),
    requests, total, workerSerialization:worker, verifyStoredSnapshot:verification,
    clientDecodeAndSession:total-worker-verification,
    limitation:'Node 同程序 worker 替身；包含真實 base64 編解碼與完整驗證，不含 Chrome IPC／IndexedDB／畫面更新。' } };
}
async function main() {
  if (process.argv[2] === '--race') { process.stdout.write(JSON.stringify(await races())); return; }
  const [baselineRoot, rawDirectory, output] = process.argv.slice(2);
  if (!output) throw Error('Supply baseline root, cached raw directory and external output directory');
  fs.mkdirSync(output, { recursive:true });
  const child = spawnSync(process.execPath, [__filename,'--race'], { encoding:'utf8', env:{ ...process.env, GLAT_BASELINE_ROOT:baselineRoot } });
  if (child.status !== 0) throw Error(child.stderr);
  const raceBefore = JSON.parse(child.stdout), raceAfter = await races();
  const before = await audit(baselineRoot), after = await audit(root);
  before.races = raceBefore; before.reproduced = raceBefore.slice(0,2).every(r=>r.firstState.reason === 'unknown-identity');
  before.firstFailure = { file:'extension/shared/content-entry.js', line:153, controller:'extension/shared/dom-controller.js:226-228',
    reason:'await 載入期間提示框變更 → freshBytes 與 verifiedBytes 不同 → pin=false → stopWithReason(unknown-identity)；Enable 不解除 stopped。' };
  fs.writeFileSync(path.resolve(root,'../GLAT-build-tooltip.baseline.json'), JSON.stringify(before,null,2)+'\n');
  fs.writeFileSync(path.join(output,'after.json'), JSON.stringify({ ...after, races:raceAfter },null,2)+'\n');
  const regressions = before.rows.filter((row,i)=>JSON.stringify(row.output)!==JSON.stringify(after.rows[i].output));
  assert.equal(regressions.length, 0); assert.equal(before.reproduced, true);
  const loaded = await transport(rawDirectory);
  const timings = { loadSnapshot:loaded.timings, ...await measure(loaded.snapshot, baselineRoot) };
  const summary = { before:before.counts, after:after.counts, regressions:regressions.length, timings,
    raceBefore, raceAfter, newTests:'tests/w11/tooltip-race.test.cjs' };
  fs.writeFileSync(path.join(output,'evidence.json'), JSON.stringify(summary,null,2)+'\n');
  fs.writeFileSync(path.join(output,'verified-snapshot.json'), JSON.stringify({ identity:loaded.snapshot.identity, documents:loaded.snapshot.documents }));
  console.log(JSON.stringify({ before:before.counts, after:after.counts, regressions:regressions.length, timings }));
}
if (require.main === module) main().catch(error=>{ console.error(error); process.exitCode=1; });
