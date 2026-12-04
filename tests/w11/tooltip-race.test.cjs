'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { page, settle } = require('../helpers/tooltip-page.cjs');
const { api, apiRoot } = require('../helpers/tooltip-page.cjs');
const { surface, harness, source } = require('../helpers/build-tooltip.cjs');
const chinese = /[\u3400-\u9fff]/;

// Scenario: A is replaced by B while the production resolver awaits its first snapshot.
// Purpose: reproduce the permanently stopped unknown-identity latch with a real build shell.
test('InterT10_deferredSnapshotTranslatesReplacementTooltipWithoutStopping', async () => {
  const p = page();
  try {
    await settle(); assert.equal(p.loads(), 1);
    const b = p.replace();
    p.gate.resolve(); await p.entry.startPromise; await settle();
    assert.notEqual(p.entry.controller.getState().reason, 'unknown-identity');
    assert.notEqual(p.entry.controller.getState().stopped, true);
    assert.match(b.nameElement.textContent, chinese); assert.match(b.descriptionElement.textContent, chinese);
  } finally { p.gate.resolve(); p.entry.dispose(); }
});
// Scenario: A disappears during load; B appears only after the empty page settles.
// Purpose: keep an empty editor neutral and continue observing late tooltips.
test('InterT20_deferredSnapshotSurvivesDisappearanceAndLaterAppearance', async () => {
  const p = page();
  try {
    await settle(); p.anchor.remove(); p.gate.resolve(); await p.entry.startPromise; await settle();
    assert.notEqual(p.entry.controller.getState().reason, 'unknown-identity');
    assert.match(p.text(), /本頁.*沒有可翻/); assert.doesNotMatch(p.text(), /失敗|比對不到/);
    const b = p.replace(); await settle(); await p.entry.controller.scan();
    assert.match(b.nameElement.textContent, chinese); assert.match(b.descriptionElement.textContent, chinese);
  } finally { p.gate.resolve(); p.entry.dispose(); }
});
// Scenario: an editor without a tooltip starts before a deferred snapshot completes.
// Purpose: start loading immediately and apply a late tooltip in its first scan.
test('InterT30_snapshotPreloadsBeforeAnyTooltipAndFirstScanTranslates', async () => {
  const p = page({ empty:true });
  try {
    await settle(); assert.equal(p.loads(), 1); assert.match(p.text(), /資料載入中/);
    p.gate.resolve(); await p.entry.startPromise;
    assert.match(p.text(), /本頁.*沒有可翻/);
    p.parent.append(p.anchor); await p.entry.controller.scan();
    assert.match(p.nameElement.textContent, chinese); assert.equal(p.loads(), 1);
  } finally { p.gate.resolve(); p.entry.dispose(); }
});
// Scenario: the document-pinned client caches a failed first load, then Enable is clicked.
// Purpose: retry all failed cache layers without requiring a page reload.
test('InterT40_failedLoadShowsErrorAndEnableRetriesSuccessfully', async () => {
  const p = page({ failed:true });
  try {
    p.gate.resolve(); await p.entry.startPromise;
    assert.match(p.text(), /資料載入失敗/);
    assert.equal(p.loads(), 1); p.enable(); await settle(); await p.entry.controller.scan();
    assert.equal(p.loads(), 2); assert.match(p.nameElement.textContent, chinese);
    assert.equal(p.entry.controller.getState().status, 'ready');
  } finally { p.gate.resolve(); p.entry.dispose(); }
});

// Scenario: a pinned native document changes route or selected patch, then returns.
// Purpose: retain SPA/patch stop semantics and require explicit Enable to resume monitoring.
test('InterT50_routeAndPatchChangesStillStopUntilExplicitEnable', async () => {
  for (const change of ['route', 'patch', 'ambiguous']) {
    const p = page();
    try {
      p.gate.resolve(); await p.entry.startPromise;
      const button = p.document.querySelector('#darktide-build-editor button'), label = button.textContent;
      if (change === 'route') p.document.location.pathname = '/abilities';
      else if (change === 'patch') button.textContent = 'Changed patch';
      else button.className = 'not-selected';
      await p.entry.controller.scan();
      assert.equal(p.entry.controller.getState().status, 'original');
      assert.equal(p.entry.controller.getState().stopped, true);
      const reason = p.entry.controller.getState().reason;
      assert.ok(['identity-changed', 'patch-selection-ambiguous', 'patch-selection-changed'].includes(reason));
      p.document.location.pathname = '/build-editor'; button.textContent = label; button.className = 'bg-primary/20';
      await p.entry.controller.scan(); assert.equal(p.entry.controller.getState().reason, reason);
      p.enable(); await settle(); await p.entry.controller.scan();
      assert.match(p.nameElement.textContent, chinese); assert.equal(p.entry.controller.getState().stopped, false);
      const next = p.replace(); await settle(); assert.match(next.nameElement.textContent, chinese);
    } finally { p.gate.resolve(); p.entry.dispose(); }
  }
});

// Scenario: each identity field, patch guard, evidence read, resolver, or client fails independently.
// Purpose: preserve every stop reason, restoration and explicit recovery without accepting a different proof.
test('InterT60_eachStopReasonRestoresAndCanRecoverAfterItsCauseIsRemoved', async () => {
  for (const fault of ['schemaVersion','gameVersion','sourceCommit','textBatch','patch','ambiguous','read','resolve','missing','unknown','pin','initialPin','client']) {
    const s = surface(), before = s.anchor.outerHTML;
    let broken = ['client','initialPin'].includes(fault);
    const base = harness(s, apiRoot); base.controller.dispose();
    const bytes = Object.assign(() => {
      if (broken && fault === 'read') throw Error('private');
      if (broken && fault === 'missing') return null;
      return base.provider();
    }, { pin:(value, identity) => !(broken && ['pin','initialPin'].includes(fault)) && base.provider.pin(value, identity) });
    const identityResolver = { resolve:async () => {
      if (broken && fault === 'resolve') throw Error('private');
      if (broken && fault === 'unknown') return { status:'unknown' };
      return { status:'verified', identity:broken && Object.hasOwn(source.identity, fault)
        ? { ...source.identity, [fault]:'changed' } : source.identity, patchLabel:'Depths of the Damned' };
    } };
    const adapter = { ...base.adapter, selectedPatchLabel:() => broken && fault === 'patch'
      ? { status:'selected', label:'Changed' } : broken && fault === 'ambiguous'
        ? { status:'ambiguous' } : base.adapter.selectedPatchLabel(s.document) };
    const h = harness(s, apiRoot, source, { adapter, identityResolver, getNativeSnapshotBytes:bytes,
      client:{ initialize:async () => broken && fault === 'client' ? null : base.result } });
    try {
      await h.controller.start();
      if (!['client','initialPin'].includes(fault)) { broken = true; await h.controller.scan(); }
      const reason = ['schemaVersion','gameVersion','sourceCommit','textBatch','missing','unknown','pin'].includes(fault) ? 'identity-changed'
        : { patch:'patch-selection-changed', ambiguous:'patch-selection-ambiguous', read:'native-evidence-error',
          resolve:'identity-resolution-error', initialPin:'native-evidence-changed', client:'no-compatible-data' }[fault];
      assert.equal(h.controller.getState().reason, reason, fault);
      assert.equal(h.controller.getState().stopped, true, fault); assert.equal(s.anchor.outerHTML, before, fault);
      broken = false; await h.controller.scan(); assert.equal(h.controller.getState().reason, reason, fault);
      await h.controller.setEnabled(true); assert.equal(h.controller.getState().status, 'ready', fault);
      assert.match(s.nameElement.textContent, chinese, fault);
    } finally { h.controller.dispose(); }
  }
});

// Scenario: a build editor rapidly mounts, removes, rewrites and rebuilds translated tooltips.
// Purpose: bound observer/scan work, restore exact nodes and survive removal inside apply.
test('InterT70_rapidTooltipLifetimesConvergeAndRestoreExactDom', async () => {
  const s = surface(), parent = s.anchor.parentElement, base = harness(s, apiRoot); base.controller.dispose();
  let scans = 0, removeDuringApply = false;
  const resolver = { ...base.resolver, async resolve(bytes) { if (++scans > 100) throw Error('scan limit exceeded'); return base.resolver.resolve(bytes); } };
  const adapter = { ...base.adapter, applySkill(slot, model) {
    if (removeDuringApply) { removeDuringApply = false; slot.anchor.remove(); }
    return base.adapter.applySkill(slot, model);
  } };
  const h = harness(s, apiRoot, source, { adapter, identityResolver:resolver, getNativeSnapshotBytes:base.provider });
  try {
    await h.controller.start();
    const mutations = s.document.metrics.mutations, deliveries = s.document.metrics.deliveries;
    for (let i = 0; i < 12; i++) {
      const next = surface(i % 2), before = next.anchor.outerHTML, nodes = [...next.descriptionElement.childNodes];
      parent.replaceChildren(next.anchor); removeDuringApply = i === 4;
      await h.controller.scan(); await settle();
      if (i === 5) { next.anchor.remove(); await h.controller.scan(); }
      await h.controller.setEnabled(false);
      assert.equal(next.anchor.outerHTML, before); assert.ok(nodes.every((n,j) => next.descriptionElement.childNodes[j] === n));
      parent.replaceChildren(); await h.controller.setEnabled(true); await settle();
    }
    assert.ok(scans <= 75, `scans=${scans}`);
    assert.ok(s.document.metrics.mutations - mutations < 900);
    assert.ok(s.document.metrics.deliveries - deliveries < 100);
    const count = scans; await settle(); assert.equal(scans, count);
  } finally { h.controller.dispose(); }
});

// Scenario: the site reuses the same tooltip element for alternating native contents.
// Purpose: replace stale records without restoring over new content or leaving old details.
test('InterT72_sameTooltipNodeCanChangeContentRepeatedly', async () => {
  const s = surface(), h = harness(s, apiRoot);
  try {
    await h.controller.start();
    for (let i = 0; i < 8; i++) {
      const fresh = surface(i % 2), nodes = [...fresh.descriptionElement.childNodes];
      s.nameElement.textContent = fresh.nameElement.textContent;
      s.descriptionElement.replaceChildren(...nodes);
      const nativeName = s.nameElement.textContent, nativeDescription = s.descriptionElement.outerHTML;
      await h.controller.scan();
      assert.match(s.nameElement.textContent, chinese); assert.match(s.descriptionElement.textContent, chinese);
      await h.controller.setEnabled(false);
      assert.equal(s.nameElement.textContent, nativeName); assert.equal(s.descriptionElement.outerHTML, nativeDescription);
      assert.ok(nodes.every((node,j) => s.descriptionElement.childNodes[j] === node));
      assert.equal(s.anchor.querySelectorAll('[data-w11-owned]').length, 0);
      await h.controller.setEnabled(true);
    }
  } finally { h.controller.dispose(); }
});

// Scenario: a known tooltip type label gains an unexpected child element.
// Purpose: reject the single unsupported structural condition without partial writes.
test('InterT75_abnormalTypeLabelKeepsTooltipNative', async () => {
  const s = surface(); s.anchor.querySelector('div.flex > div').append(s.document.createElement('b'));
  const before = s.anchor.outerHTML, h = harness(s, apiRoot);
  try { await h.controller.start(); assert.equal(s.anchor.outerHTML, before); }
  finally { h.controller.dispose(); }
});

// Scenario: resolver and controller see the same snapshot repeatedly and a different snapshot object.
// Purpose: construct each snapshot's models once and share the identical arrays at both call sites.
test('InterT80_snapshotViewModelsAreBuiltOnceAndSharedWithController', async () => {
  let skills = 0, weapons = 0;
  const presentation = api('presentation');
  const resolver = api('production-dataset').createProductionDatasetResolver({ loadSnapshot:async () => ({ status:'ready', identity:source.identity, snapshot:source }),
    presentationApi:{ ...presentation, buildSkillViewModels(s) { skills++; return presentation.buildSkillViewModels(s); },
      buildWeaponFamilyViewModels(s) { weapons++; return presentation.buildWeaponFamilyViewModels(s); } } });
  const s = surface(), h = harness(s, apiRoot, source, { identityResolver:resolver,
    buildViewModels:() => { throw Error('controller rebuilt models'); }, buildWeaponFamilyViewModels:() => { throw Error('controller rebuilt weapons'); } });
  try {
    await h.controller.start(); for (let i = 0; i < 4; i++) await h.controller.scan();
    assert.equal(h.controller.getState().status, 'ready'); assert.equal(skills, 1); assert.equal(weapons, 1);
    const cached = resolver.getViewModels(source); assert.equal(cached, resolver.getViewModels(source));
    const next = { ...source }; assert.notEqual(resolver.getViewModels(next), cached);
    assert.equal(skills, 2); assert.equal(weapons, 2);
  } finally { h.controller.dispose(); }
});
