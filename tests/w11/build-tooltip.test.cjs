'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { surface, harness, source, fixture } = require('../helpers/build-tooltip.cjs');
const { startPage, stateText } = require('../../extension/shared/content-entry.js');
const { createDocument } = require('../helpers/skill-dom.cjs');
const { surface: card } = require('../helpers/live-coverage.cjs');
const { raw } = require('../helpers/source-data-server.cjs');
const { displayFixture } = require('../helpers/source-data-display.cjs');
const { createMessageHandler } = require('../../extension/shared/service-worker.js');
const loader = require('../../extension/shared/loader.js');

async function page({ empty = false, mixed = false, failure = false, delayed = false, pathname = '/abilities', suppliedDocument } = {}) {
  const document = suppliedDocument || createDocument('https://darktide.gameslantern.com' + pathname);
  const listeners = new Map();
  const addEventListener = (name, callback) => { const callbacks = listeners.get(name) || new Set(); callbacks.add(callback); listeners.set(name, callbacks); };
  const removeEventListener = (name, callback) => listeners.get(name)?.delete(callback);
  const fire = (name, event) => { for (const callback of listeners.get(name) || []) callback(event); };
  const ability = !empty && pathname === '/abilities' ? card({ name:'Example', descriptionHtml:'Complete English description.<br /><br />Second paragraph.' }, document) : null;
  if (mixed) card({ name:'Example', descriptionHtml:'Different description.' }, document);
  let release, requests = 0, manifests = 0;
  const gate = delayed ? new Promise(resolve => { release = resolve; }) : Promise.resolve();
  const data = displayFixture();
  data.current.gameVersion = '1.13.4';
  data.current.sourceCommit = 'a'.repeat(40); data.current.textBatch = '26101089';
  for (const key of ['skills', 'weapons', 'blessings', 'terms']) {
    data[key].gameVersion = '1.13.4'; data[key].sourceCommit = 'a'.repeat(40); data[key].textBatch = '26101089';
  }
  data.current.path = 'data/1.13.4'; data.current.versions = ['1.13.4'];
  const snapshot = await loader.verifyStoredSnapshot(raw(data));
  const result = { status:'ready', source:'active', identity:snapshot.identity, snapshot };
  const handler = createMessageHandler({ runtime:{ id:'test-extension' }, coordinator:{ getSnapshot: async () => result } });
  const sender = { id:'test-extension', origin:document.location.origin, url:document.location.href, frameId:0, tab:{ id:1 } };
  const runtime = { getManifest() { manifests++; return { version:'7.8.9' }; }, async sendMessage(message) {
    requests++; await gate;
    if (failure && (failure !== 'once' || requests === 1)) return { ok:true, result:{ status:'original', source:'original', snapshot:null, reason:'no-compatible-data' } };
    return new Promise(resolve => handler(message, sender, resolve));
  } };
  const entry = startPage({ document, location:document.location, chrome:{ runtime }, crypto:globalThis.crypto,
    addEventListener, removeEventListener }, { legacyFixture: true });
  return { entry, document, ability, snapshot, release, fire, requests:() => requests, manifests:() => manifests,
    text: selector => entry.controls.querySelector(selector).textContent,
    visibleText: () => [...document.querySelectorAll('*')].map(element => element.textContent || '').join('\n'),
    visibleAttributes: () => [...document.querySelectorAll('*')].flatMap(element =>
      ['aria-label', 'title'].map(name => element.getAttribute(name) || '')).join('\n') };
}

// Scenario: an actual runtime supplies a manifest before a delayed verified snapshot.
// Purpose: keep all three information fields visible and read the installed version dynamically.
test('InterT10_panelShowsManifestDataAndAppliedCountBeforeAndAfterLoad', async () => {
  const p = await page({ delayed:true });
  try {
    // Given: the native card has two separate description text nodes.
    const { anchor, nameElement, descriptionElement } = p.ability;
    const original = anchor.outerHTML;
    assert.equal(nameElement.textContent, 'Example');
    assert.equal(descriptionElement.textContent, 'Complete English description.Second paragraph.');
    assert.equal([...descriptionElement.childNodes].filter(n => n.nodeType === 3 && n.textContent.trim()).length, 2);
    assert.equal(p.text('[data-w11-extension-version]'), '擴充功能 v7.8.9');
    assert.equal(p.text('[data-w11-data-version]'), '資料：尚未載入');
    assert.equal(p.text('[data-w11-applied-count]'), '本頁已辨識 0 處');
    p.release(); await p.entry.startPromise;
    // When: the verified data is released. Then: both fields change at one applied location.
    assert.notEqual(nameElement.textContent, 'Example');
    assert.notEqual(descriptionElement.textContent, 'Complete English description.Second paragraph.');
    assert.ok([...descriptionElement.childNodes].filter(n => n.nodeType === 3 && n.textContent.trim()).length >= 2);
    assert.doesNotMatch(anchor.textContent, /1\.13\.4|7\.8\.9|26101089|a{7}/);
    assert.equal(p.text('[data-w11-data-version]'), '資料 1.13.4');
    assert.equal(p.text('[data-w11-applied-count]'), '本頁已辨識 1 處');
    assert.match(p.text('[data-w11-extension-version]'), /v7\.8\.9/);
    assert.match(p.visibleText(), /1\.13\.4/);
    const forbidden = /(a{40}|a{7}|26101089|https?:\/\/|未實測|未驗證來源|example-batch)/i;
    assert.doesNotMatch(p.visibleText(), forbidden, 'visible extension text must not expose source identity or links');
    assert.doesNotMatch(p.visibleAttributes(), forbidden, 'aria-label and title must not expose source identity or links');
    assert.equal(p.text('[role="status"]'), '只翻譯與資料逐項相符的原文。');
    assert.equal(p.manifests(), 1); assert.equal(p.requests(), 5);
    await p.entry.controller.setEnabled(false);
    assert.equal(p.text('[data-w11-applied-count]'), '本頁已辨識 0 處');
    assert.equal(anchor.outerHTML, original);
    assert.equal(p.text('[role="status"]'), '已切回原站內容。');
  } finally { p.release(); p.entry.dispose(); }
});
// Scenario: the blessing-traits route receives a pinned local snapshot for its independent reader.
// Purpose: keep the reader's scope note free of source identity while preserving allowed version fields in the extension panel.
test('InterT15_blessingReaderScopeNoteOmitsDataVersionAndSourceIdentity', async () => {
  const p = await page({ pathname:'/weapon-blessing-traits' });
  try {
    await p.entry.startPromise;
    await new Promise(resolve => setTimeout(resolve, 0));
    const note = p.document.querySelector('[data-w11-blessing-reader-source]');
    assert.ok(note, 'independent blessing reader scope note should render');
    assert.equal(note.textContent, '獨立閱讀器，未驗證此頁原生祝福或階級適用性。');
    assert.match(p.text('[data-w11-data-version]'), /1\.13\.4/);
    assert.match(p.text('[data-w11-extension-version]'), /v7\.8\.9/);
    const forbidden = /(a{40}|a{7}|26101089|https?:\/\/|未實測|未驗證來源|example-batch)/i;
    const exposed = [...p.document.querySelectorAll('*')].flatMap(element => [element.textContent || '',
      element.getAttribute('aria-label') || '', element.getAttribute('title') || '']).join('\n');
    assert.doesNotMatch(exposed, forbidden);
  } finally { p.entry.dispose(); }
});

// Scenario: the first reader preload fails before a persisted pagehide and pageshow.
// Purpose: a successful retry restores exactly one reader without additional loads.
test('InterT16_bfcacheRetryRestoresIndependentBlessingReader', async () => {
  const p = await page({ pathname:'/weapon-blessing-traits', failure:'once', delayed:true });
  try {
    p.release(); await p.entry.startPromise; await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(p.requests(), 1);
    assert.equal(p.document.querySelector('[data-w11-blessing-reader-source]'), null);
    p.fire('pagehide', { persisted:true }); p.fire('pageshow', { persisted:true });
    await new Promise(resolve => setTimeout(resolve, 0));
    await p.entry.controller.scan();
    assert.match(p.text('[data-w11-data-version]'), /1\.13\.4/);
    assert.equal(p.document.querySelectorAll('[data-w11-blessing-reader-source]').length, 1);
    const requests = p.requests();
    p.entry.controls.querySelector('button').fire('click');
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(p.document.querySelectorAll('[data-w11-blessing-reader-source]').length, 1);
    assert.equal(p.requests(), requests);
  } finally { p.entry.dispose(); }
});

// Scenario: a valid tooltip is visible while the patch has zero or two selected buttons.
// Purpose: explain the ambiguous version and leave the entire tooltip native.
for (const selected of [0, 2]) test(`InterT${17 + selected}_ambiguousPatch${selected}ShowsVersionFailure`, async () => {
  const s = surface(); const button = s.document.querySelector('button');
  if (selected === 0) button.classList.remove('bg-primary/20');
  else { const extra = s.document.createElement('button'); extra.className = 'bg-primary/20'; extra.textContent = 'other'; button.parentElement.append(extra); }
  const before = s.anchor.outerHTML;
  const p = await page({ pathname:'/build-editor', suppliedDocument:s.document });
  try {
    await p.entry.startPromise;
    assert.equal(s.anchor.outerHTML, before);
    assert.match(p.text('[role="status"]'), /無法確認原站選用的遊戲版本/);
  } finally { p.entry.dispose(); }
});

// Scenario: one exact card and one unmatched card coexist.
// Purpose: count actual name/description applications and explain partial original content.
test('InterT20_panelCountsOnlyAppliedPairsAndReportsUnmatchedCards', async () => {
  const p = await page({ mixed:true });
  try {
    await p.entry.startPromise;
    assert.equal(p.text('[data-w11-applied-count]'), '本頁已辨識 1 處');
    assert.match(p.text('[role="status"]'), /提示框／卡片比對不到（1 處保留原文）/);
    assert.equal(p.entry.controller.getState().unmatchedCount, 1);
    await p.entry.controller.scan(); assert.equal(p.requests(), 5);
  } finally { p.entry.dispose(); }
});
// Scenario: preload fails with or without a native card.
// Purpose: expose a retryable load error even on an empty editor.
test('InterT30_panelSeparatesEmptyPageFromUnloadedData', async () => {
  for (const empty of [true, false]) {
    const p = await page({ empty, failure:true });
    try {
      await p.entry.startPromise;
      assert.equal(p.text('[data-w11-applied-count]'), '本頁已辨識 0 處');
      assert.equal(p.text('[data-w11-data-version]'), '資料：尚未載入');
      assert.match(p.text('[role="status"]'), /資料載入失敗/);
      assert.equal(p.requests(), 1);
    } finally { p.entry.dispose(); }
  }
});
// Scenario: the real client/document-session/worker protocol fails once, then returns valid raw bytes.
// Purpose: verify direct setEnabled(true) retries all production cache layers and re-verifies integrity.
test('InterT35_realClientRetriesFailedDocumentSessionAndVerifiesWorkerBytes', async () => {
  const p = await page({ failure:'once' });
  try {
    await p.entry.startPromise; assert.match(p.text('[role="status"]'), /資料載入失敗/);
    await p.entry.controller.setEnabled(true);
    assert.equal(p.entry.controller.getState().status, 'ready');
    assert.equal(p.text('[data-w11-applied-count]'), '本頁已辨識 1 處');
    assert.equal(p.requests(), 6);
  } finally { p.entry.dispose(); }
});
// Scenario: the real document session fails after the user disables translation during preload.
// Purpose: the first re-enable starts a fresh request and applies the verified tooltip.
test('InterT36_realClientRetriesPreloadFailureWhileDisabled', async () => {
  const p = await page({ failure:'once', delayed:true });
  try {
    await p.entry.controller.setEnabled(false); p.release(); await p.entry.startPromise;
    assert.equal(p.requests(), 1);
    await p.entry.controller.setEnabled(true);
    assert.equal(p.requests(), 6);
    assert.equal(p.entry.controller.getState().status, 'ready');
    assert.equal(p.text('[data-w11-applied-count]'), '本頁已辨識 1 處');
  } finally { p.release(); p.entry.dispose(); }
});
// Scenario: the controller exposes safe failure categories, including worker verification failures.
// Purpose: distinguish exceptions from exact-match misses without displaying exception text.
test('UnitT40_statusExplainsIdentityEvidencePatchAndLoadingFailures', () => {
  for (const [reason, text] of [
    ['native-evidence-error', /身分驗證失敗.*讀取原站內容/],
    ['identity-resolution-error', /身分驗證失敗.*核對本機資料/],
    ['native-evidence-unavailable', /身分驗證失敗.*缺少原站內容/],
    ['native-evidence-changed', /身分驗證失敗.*原站內容已變更/],
    ['unknown-identity', /身分驗證失敗/],
    ['patch-selection-ambiguous', /無法確認原站選用的遊戲版本/]
  ]) assert.match(stateText({ status:'original', reason }), text);
  assert.match(stateText({ reason:'no-matching-presentation', candidateCount:2, unmatchedCount:2 }, { status:'ready', snapshot:source }), /比對不到（2 處保留原文）/);
  assert.match(stateText({ reason:'no-matching-presentation', candidateCount:1 }, { status:'original', reason:'worker-snapshot-invalid' }), /資料完整性驗證失敗/);
});
// Scenario: a normal exact-match page completes its production content flow.
// Purpose: ensure expected operational misses never pollute the console with warnings or errors.
test('UnitT50_formalContentFlowDoesNotWarnOrError', async () => {
  const warnings = [], errors = [];
  const originalWarn = console.warn, originalError = console.error;
  console.warn = (...args) => warnings.push(args);
  console.error = (...args) => errors.push(args);
  let p;
  try {
    p = await page();
    await p.entry.startPromise;
    assert.deepEqual(warnings, []);
    assert.deepEqual(errors, []);
  } finally {
    p?.entry.dispose(); console.warn = originalWarn; console.error = originalError;
  }
});
// Scenario: evidence read, resolver, missing bytes, and pin each fail independently.
// Purpose: classify the actual failure stage, suppress raw exceptions, and never apply a partial translation.
test('InterT45_controllerClassifiesEachEvidenceFailure', async () => {
  for (const [reason, options] of [
    ['native-evidence-error', { getNativeSnapshotBytes:() => { throw Error('private detail'); } }],
    ['identity-resolution-error', { identityResolver:{ resolve:() => { throw Error('private detail'); } } }],
    ['native-evidence-unavailable', { getNativeSnapshotBytes:() => null }],
    ['native-evidence-changed', { getNativeSnapshotBytes:Object.assign(() => new Uint8Array([1]), { pin:() => false }),
      identityResolver:{ resolve:async () => ({ status:'verified', identity:source.identity, patchLabel:'Depths of the Damned' }) } }]
  ]) {
    const s = surface(), before = s.anchor.outerHTML, h = harness(s, undefined, source, options);
    try { await h.controller.start(); assert.equal(h.controller.getState().reason, reason); assert.equal(s.anchor.outerHTML, before); }
    finally { h.controller.dispose(); }
  }
});
// Scenario: both user-captured tooltip structures traverse the production resolver and controller.
// Purpose: preserve measured successes, colored span identities, exact restoration, and stable rescans.
test('InterT50_userCapturedTooltipsTranslateAndRestoreOriginalNodes', async () => {
  for (const index of [0,1]) {
    const s = surface(index), before = s.anchor.outerHTML, h = harness(s);
    const nodes = [...s.descriptionElement.childNodes], spans = s.descriptionElement.querySelectorAll('span');
    try {
      await h.controller.start(); assert.equal(h.controller.getState().status, 'ready');
      assert.match(s.nameElement.textContent, /[\u3400-\u9fff]/); assert.match(s.descriptionElement.textContent, /[\u3400-\u9fff]/);
      assert.ok(spans.every(span => s.descriptionElement.contains(span)));
      const after = s.anchor.outerHTML;
      for (let i = 0; i < 4; i++) { await h.controller.scan(); assert.equal(s.anchor.outerHTML, after); }
      await h.controller.setEnabled(false); assert.equal(s.anchor.outerHTML, before);
      assert.ok(nodes.every((n,i) => s.descriptionElement.childNodes[i] === n));
    } finally { h.controller.dispose(); }
  }
});
// Scenario: name, numeric value, selected patch, or inline element differs by one condition.
// Purpose: require the complete tooltip to remain native when one trust condition fails.
for (const [index, [name, change]] of [
  ['nameDescriptionMismatch', s => { s.nameElement.textContent = 'Plasteel Plates'; }],
  ['wrongNumericValue', s => { s.descriptionElement.querySelector('span').textContent = '+51%'; }],
  ['ambiguousPatch', s => { const b=s.document.createElement('button'); b.className='bg-primary/20'; b.textContent='other'; s.document.querySelector('button').parentElement.append(b); }],
  ['unknownInlineElement', s => { s.descriptionElement.append(s.document.createElement('b')); }]
].entries()) test(`InterT${60+index}_${name}KeepsWholeTooltipNative`, async () => {
  const s = surface(); change(s); const before = s.anchor.outerHTML, h = harness(s);
  try { await h.controller.start(); assert.equal(s.anchor.outerHTML, before); assert.equal(h.controller.getState().status, 'original'); }
  finally { h.controller.dispose(); }
});
// Scenario: identical Source Data records share the same name and description.
// Purpose: require exactly one source identity rather than collapsing duplicates.
test('InterT65_duplicateExactSourceRecordsKeepTooltipNative', async () => {
  const s=surface(), snapshot=structuredClone(source), item=snapshot.documents.skills.items.find(i=>i.name.en==="Go Get 'Em!");
  snapshot.documents.skills.items.push({ ...structuredClone(item), id:'duplicate-record' });
  const before=s.anchor.outerHTML, h=harness(s,undefined,snapshot);
  try {
    assert.equal((await h.resolver.resolve(h.provider())).status,'unknown');
    await h.controller.start(); assert.equal(s.anchor.outerHTML,before); assert.equal(h.controller.getState().status,'original');
  }
  finally { h.controller.dispose(); }
});
// Scenario: a verified page identity still has two exact per-item candidates.
// Purpose: independently lock the controller's uniqueness guard after identity resolution.
test('InterT66_controllerRequiresUniqueItemEvenWithVerifiedPageIdentity', async () => {
  const s=surface(), snapshot=structuredClone(source), item=snapshot.documents.skills.items.find(i=>i.name.en==="Go Get 'Em!");
  snapshot.documents.skills.items.push({ ...structuredClone(item), id:'duplicate-record' });
  const before=s.anchor.outerHTML, h=harness(s,undefined,snapshot, { identityResolver:{ resolve:async () => ({ status:'verified', identity:source.identity, patchLabel:'Depths of the Damned' }) } });
  try { await h.controller.start(); assert.equal(s.anchor.outerHTML,before); }
  finally { h.controller.dispose(); }
});
// Scenario: the site changes a name between controller observation and adapter apply.
// Purpose: independently lock the adapter's final exact check before any title writes.
test('InterT67_applyRechecksLiveObservationBeforeWriting', async () => {
  const s=surface(), base=harness(s); base.controller.dispose();
  const h=harness(s,undefined,source,{adapter:{...base.adapter,applySkill(slot,model){
    s.nameElement.textContent='Untrusted name';
    return base.adapter.applySkill(slot,model);
  }}});
  try { await h.controller.start(); assert.equal(s.nameElement.textContent,'Untrusted name'); assert.match(s.descriptionElement.textContent,/Your Cyber-Mastiff/); }
  finally { h.controller.dispose(); }
});
// Scenario: all captured descriptions enter the actual build wrapper in one native snapshot.
// Purpose: lock 494/487 coverage, maintain all source spans, and restore every original node.
test('InterT70_allRealDescriptionsRetainBuildTooltipCoverage', async () => {
  const first=surface(0,fixture.rows[0]), surfaces=[first];
  for (const row of fixture.rows.slice(1)) { const s=surface(0,row); first.anchor.parentElement.append(s.anchor); surfaces.push(s); }
  const originals=surfaces.map(s=>s.anchor.outerHTML), nodes=surfaces.map(s=>[...s.descriptionElement.childNodes]);
  const originalText=surfaces.map(s=>s.descriptionElement.textContent), h=harness(first);
  try {
    await h.controller.start();
    assert.equal(surfaces.filter((s,i)=>s.nameElement.textContent!==fixture.rows[i].name).length,494);
    assert.equal(surfaces.filter((s,i)=>s.descriptionElement.textContent!==originalText[i]).length,487);
    await h.controller.setEnabled(false);
    assert.deepEqual(surfaces.map(s=>s.anchor.outerHTML),originals);
    assert.ok(surfaces.every((s,i)=>nodes[i].every((n,j)=>s.descriptionElement.childNodes[j]===n)));
  } finally { h.controller.dispose(); }
});
