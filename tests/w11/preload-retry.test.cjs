'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { surface, harness, source } = require('../helpers/build-tooltip.cjs');
const { createProductionDatasetResolver } = require('../../extension/shared/production-dataset.js');

function setup() {
  const s = surface(); let release, calls = 0;
  const gate = new Promise(resolve => { release = resolve; });
  const ready = { status:'ready', snapshot:source, identity:source.identity };
  const resolver = createProductionDatasetResolver({ loadSnapshot: () => { calls++; return calls === 1 ? gate : ready; } });
  const h = harness(s, undefined, source, { identityResolver:resolver });
  const preload = resolver.loadPinnedSnapshotForReading();
  return { s, h, resolver, preload, release, ready, calls:() => calls };
}
// Scenario: loading fails after translation is disabled during preload.
// Purpose: the first re-enable retries and translates the tooltip.
test('InterT10_reenableRetriesFailureWhileDisabled', async () => {
  const p = setup();
  try {
    await p.h.controller.setEnabled(false); p.release(null); await p.preload;
    await p.h.controller.setEnabled(true);
    assert.equal(p.calls(), 2); assert.match(p.s.nameElement.textContent, /[\u3400-\u9fff]/);
    assert.notEqual(p.h.controller.getState().reason, 'snapshot-load-failed');
  } finally { p.h.controller.dispose(); }
});
// Scenario: re-enable while the first preload has not settled, including after disable.
// Purpose: reuse the in-flight request and translate after it resolves.
test('InterT20_reenableReusesPendingPreload', async () => {
  const p = setup();
  try {
    const first = p.h.controller.setEnabled(true);
    await p.h.controller.setEnabled(false);
    const second = p.h.controller.setEnabled(true);
    await new Promise(resolve => setImmediate(resolve)); assert.equal(p.calls(), 1);
    p.release(p.ready); await Promise.all([p.preload, first, second]);
    assert.equal(p.calls(), 1); assert.match(p.s.nameElement.textContent, /[\u3400-\u9fff]/);
  } finally { p.release(p.ready); p.h.controller.dispose(); }
});
// Scenario: a successful snapshot and its view models are cached before re-enable.
// Purpose: retain the same snapshot and view model object without another load.
test('InterT30_reenablePreservesSuccessfulCache', async () => {
  const p = setup();
  try {
    p.release(p.ready); const snapshot = await p.preload; const models = p.resolver.getViewModels(snapshot);
    await p.h.controller.setEnabled(true);
    assert.equal(p.calls(), 1); assert.strictEqual(await p.resolver.loadPinnedSnapshotForReading(), snapshot);
    assert.strictEqual(p.resolver.getViewModels(snapshot), models);
  } finally { p.h.controller.dispose(); }
});
