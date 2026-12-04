const test = require('node:test');
const assert = require('node:assert/strict');
const view = require('../../extension/shared/view-model.js');
const presentation = require('../../extension/shared/presentation.js');
const { createDomAdapter } = require('../../extension/shared/dom-adapter.js');
const { createDomController } = require('../../extension/shared/dom-controller.js');
const { createNativeEvidenceProvider } = require('../../extension/shared/content-entry.js');
const { createProductionDatasetResolver } = require('../../extension/shared/production-dataset.js');
const { walkItem, snapshot, surface } = require('../helpers/numeric-reorder.cjs');
const modelFor = item => presentation.buildSkillViewModels(snapshot(item))[0];
const spans = s => s.descriptionElement.querySelectorAll('span');
function sameNodes(actual, expected) {
  assert.equal(actual.length, expected.length);
  actual.forEach((node, index) => assert.equal(node === expected[index], true, 'node identity at ' + index));
}
const settle = async () => { for (let i = 0; i < 15; i++) await new Promise(resolve => setImmediate(resolve)); };

// Scenario: scalar parameters have different English and Chinese orders.
// Purpose: retain keys, positions, units and literal suffixes in both resolved plans.
test('UnitT10_namedParametersResolveInTemplateOrder', () => {
  const result = view.resolveSkillDescription(walkItem());
  assert.equal(result.status, 'resolved');
  assert.equal(result.english.text, 'Spending 1 Stamina replenishes 10% Toughness over 3s.');
  assert.equal(result.chinese.text, '消耗1耐力時會在3秒內恢復10%韌性。');
  assert.deepEqual(result.chinese.params.map(row => row.key), ['stamina', 'duration', 'toughness']);
  assert.deepEqual(result.english.params.map(row => row.occurrence), [0, 1, 2]);
  assert.equal(result.english.params[1].unit, 'percent');
  const model = modelFor(walkItem()); assert.equal(model.nativeDescription, walkItem().official.en);
  assert.equal(model.translatedDescription, result.chinese.text);
});
for (const [index, kind] of ['card', 'detail', 'tooltip', 'build'].entries()) {
  // Scenario: the captured /abilities description is wrapped in each supported surface.
  // Purpose: preserve span identity, style and listeners through reordering and exact restoration.
  test(`InterT${20 + index}_walkItOff_${kind}_reordersAndRestoresOriginalHtml`, () => {
    const s = surface(kind), adapter = createDomAdapter(s), slots = adapter.collectSkillSlots(s.document);
    assert.equal(slots.length, 1, kind);
    const before = s.anchor.outerHTML, original = spans(s), styles = original.map(span => span.getAttribute('style'));
    let clicks = 0; original[1].addEventListener('click', () => clicks++);
    const record = adapter.applySkill(slots[0], modelFor(walkItem())); assert.ok(record);
    assert.equal(s.descriptionElement.textContent, '消耗1耐力時會在3秒內恢復10%韌性。');
    sameNodes(spans(s), [original[0], original[2], original[1]]);
    assert.deepEqual(spans(s).map(span => span.textContent), ['1', '3', '10%']);
    for (const [i, span] of original.entries()) assert.equal(span.getAttribute('style'), styles[i]);
    original[1].fire('click'); assert.equal(clicks, 1);
    assert.equal(adapter.observe(slots[0], record).description, view.resolveSkillDescription(walkItem()).english.text);
    adapter.restore(record); assert.equal(s.anchor.outerHTML, before);
  });
}
const invalidItems = [
  ['unknownParameter', x => { x.values.params.stamina.unknown = 'DYNAMIC_VALUE'; }, 'unknown-parameter'],
  ['multipleValues', x => { x.values.params.stamina.value = [1, 2]; }, 'multiple-values'],
  ['identicalArrayStillRejected', x => { x.values.params.stamina.value = [1, 1]; }, 'multiple-values'],
  ['missingKey', x => { delete x.values.params.stamina; }, 'missing-parameter'],
  ['missingChineseTokenCategoryC', x => { x.official.zh = '消耗{stamina:%s}耐力時會在3秒內恢復{toughness:%s}韌性。'; }, 'parameter-multiset-mismatch'],
  ['unknownChineseBraces', x => { x.official.zh += '{unrecognized}'; }, 'unsupported-token'],
  ['unsupportedKey', x => { x.official.en += '{invented_key:%s}'; x.official.zh += '{invented_key:%s}'; x.values.params.invented_key = { value: 1 }; }, 'unsupported-token'],
  ['unsupportedFormat', x => { x.official.zh = x.official.zh.replace('{stamina:%s}', '{stamina:%d}'); }, 'unsupported-token'],
  ['unsafeFinalChineseText', x => { x.official.zh += '<'; }, 'unsafe-text'],
  ['uncertainUnit', x => { x.values.params.stamina.unit = 'ratio'; }, 'uncertain-format'],
  ['localizationReferenceNotGuessed', x => { x.values.params.stamina.value = 'loc_missing'; }, 'uncertain-format']
];
for (const [index, [name, change, reason]] of invalidItems.entries()) {
  // Scenario: precisely one template or parameter constraint is violated in valid data.
  // Purpose: reject the whole zero-BR translation with a stable reason rather than guessing.
  test(`UnitT${30 + index}_${name}_keepsEnglish`, () => {
    const item = walkItem(); change(item); assert.equal(view.resolveSkillDescription(item).reason, reason);
    const s = surface(), before = s.anchor.outerHTML, adapter = createDomAdapter(s);
    const slot = adapter.collectSkillSlots(s.document)[0]; assert.ok(slot);
    assert.equal(adapter.applySkill(slot, modelFor(item)) === null, true); assert.equal(s.anchor.outerHTML, before);
  });
}
const invalidDom = [
  ['spanValueMismatch', s => { spans(s)[0].textContent = '2'; }],
  ['literalWhitespaceMismatch', s => { s.descriptionElement.childNodes[0].nodeValue = 'Spending  '; }],
  ['wrongColor', s => { spans(s)[0].setAttribute('style', 'color: rgb(1,2,3);'); }],
  ['unknownElement', s => { const span = spans(s)[0], b = s.document.createElement('b'); b.textContent = span.textContent; b.setAttribute('style', span.getAttribute('style')); span.parentNode.insertBefore(b, span); span.remove(); }],
  ['unknownAttribute', s => { spans(s)[0].setAttribute('title', 'value'); }],
  ['additionalStyle', s => { spans(s)[0].setAttribute('style', 'color: rgb(226,199,126); display:block;'); }],
  ['nestedSpan', s => { const span = spans(s)[0], child = s.document.createElement('span'); child.textContent = span.textContent; span.replaceChildren(child); }],
  ['oneBreak', s => { s.descriptionElement.append(s.document.createElement('br')); }]
];
for (const [index, [name, change]] of invalidDom.entries()) {
  // Scenario: the real fixture violates just one shape or positional constraint.
  // Purpose: prevent normalized text, aliases or matching numbers from bypassing node validation.
  test(`UnitT${50 + index}_${name}_keepsEnglish`, () => {
    for (const kind of ['card', 'detail', 'tooltip', 'build']) {
      const s = surface(kind); change(s);
      const adapter = createDomAdapter(s), before = s.anchor.outerHTML;
      const slot = { ...s, gameslanternId: 'observed-id', tooltip: ['tooltip', 'build'].includes(kind), detail: kind === 'detail' };
      const model = { ...modelFor(walkItem()), aliases: { ids: ['observed-id'] } };
      // The existing authoritative ID match deliberately bypasses text identity;
      // each positional guard must still reject the otherwise valid candidate.
      assert.equal(adapter.applySkill(slot, model) === null, true); assert.equal(s.anchor.outerHTML, before);
      if (index >= 2) assert.equal(adapter.collectSkillSlots(s.document).length, 0);
    }
  });
}
// Scenario: distinct keys display identical values and a repeated key has adjacent tokens.
// Purpose: bind by token occurrence and support empty literals without merging spans.
test('UnitT60_duplicateValuesAndEmptyLiteralsKeepSemanticSpanIdentity', () => {
  const item = walkItem(); item.values.params.duration.value = 1;
  item.official.en = '{stamina:%s}{duration:%s} then {stamina:%s}.';
  item.official.zh = '先{duration:%s}，再{stamina:%s}{stamina:%s}';
  const plan = view.resolveSkillDescription(item), s = surface('card', { item, plan: plan.english });
  const adapter = createDomAdapter(s), original = spans(s), before = s.anchor.outerHTML;
  const record = adapter.applySkill(adapter.collectSkillSlots(s.document)[0], modelFor(item));
  assert.ok(record); assert.equal(s.descriptionElement.textContent, '先1，再11');
  sameNodes(spans(s), [original[1], original[0], original[2]]);
  adapter.restore(record); assert.equal(s.anchor.outerHTML, before);
});
// Scenario: a known two-BR description enters the legacy renderer.
// Purpose: retain paragraph output and restore original markup exactly.
test('UnitT70_twoBreakLegacyDescriptionStillTranslatesAndRestores', () => {
  const item = walkItem(); item.official = { en: 'First.\n\nSecond.', zh: '第一段。\n\n第二段。' };
  const s = surface('detail', { item, legacy: true }), adapter = createDomAdapter(s), before = s.anchor.outerHTML;
  const slots = adapter.collectSkillSlots(s.document); assert.equal(slots.length, 1);
  const record = adapter.applySkill(slots[0], modelFor(item)); assert.ok(record);
  assert.equal(s.descriptionElement.textContent, '第一段。第二段。'); assert.equal(s.descriptionElement.querySelectorAll('br').length, 2);
  adapter.restore(record); assert.equal(s.anchor.outerHTML, before);
});
// Scenario: a parameterized description has the legacy two-BR shape.
// Purpose: never feed newly expanded templates to the old paragraph flattener and empty native spans.
test('UnitT72_legacyParameterizedSpansRemainUntouched', () => {
  const item = walkItem(); item.official.en += '\n\nLast.'; item.official.zh += '\n\n最後。';
  const s = surface('detail', { item }), adapter = createDomAdapter(s);
  s.descriptionElement.append(s.document.createElement('br'), s.document.createElement('br'), s.document.createTextNode('Last.'));
  const before = s.descriptionElement.outerHTML, original = spans(s);
  const record = adapter.applySkill(adapter.collectSkillSlots(s.document)[0], modelFor(item)); assert.ok(record);
  assert.equal(s.descriptionElement.outerHTML, before); sameNodes(spans(s), original);
  adapter.restore(record); assert.equal(s.descriptionElement.outerHTML, before);
});
// Scenario: a protected ancestor contains an otherwise supported card.
// Purpose: preserve editable, guide and article exclusions.
test('UnitT75_protectedContainersAreStillExcluded', () => {
  for (const protection of ['article', 'input', 'textarea', 'contenteditable', 'guide', 'ck-content']) {
    const s = surface();
    if (['article', 'input', 'textarea'].includes(protection)) { const wrapper = s.document.createElement(protection); s.parent.append(wrapper); wrapper.append(s.anchor); }
    else if (protection === 'contenteditable') s.parent.setAttribute('contenteditable', 'true');
    else if (protection === 'guide') s.parent.id = 'guide'; else s.parent.className = protection;
    assert.equal(createDomAdapter(s).collectSkillSlots(s.document).length, 0, protection);
  }
});
async function controllerHarness(kind = 'card') {
  const s = surface(kind), data = snapshot(), adapter = createDomAdapter(s);
  const provider = createNativeEvidenceProvider({ document: s.document, adapter });
  const resolver = createProductionDatasetResolver({ loadSnapshot: async () => ({ status: 'ready', snapshot: data, identity: data.identity }) });
  let scans = 0;
  const controller = createDomController({ document: s.document, adapter, getNativeSnapshotBytes: provider,
    identityResolver: resolver, client: { initialize: async () => ({ status: 'ready', snapshot: data, identity: data.identity }) }, onStatus: () => { scans++; } });
  return { ...s, adapter, controller, scanCount: () => scans };
}
// Scenario: expanded native evidence reaches the production resolver and language controls.
// Purpose: verify complete integration and that self-generated mutations settle.
test('InterT80_controllerResolvesExpandedEvidenceTogglesAndSettles', async () => {
  const s = await controllerHarness(), before = s.anchor.outerHTML;
  try {
    await s.controller.start(); await settle(); assert.equal(s.controller.getState().status, 'ready');
    assert.equal(s.descriptionElement.textContent, '消耗1耐力時會在3秒內恢復10%韌性。');
    const scans = s.scanCount(); await settle(); assert.equal(s.scanCount(), scans);
    await s.controller.scan(); assert.equal(s.descriptionElement.textContent, '消耗1耐力時會在3秒內恢復10%韌性。');
    await s.controller.setEnabled(false); assert.equal(s.anchor.outerHTML, before);
    await s.controller.setEnabled(true); assert.equal(s.descriptionElement.textContent, '消耗1耐力時會在3秒內恢復10%韌性。');
  } finally { s.controller.dispose(); }
  assert.equal(s.anchor.outerHTML, before);
});
// Scenario: SPA rendering replaces translated description nodes with fresh English nodes.
// Purpose: retain new span identities and never resurrect detached old spans.
test('InterT85_spaRerenderUsesNewNodesAndRestoresTheirOriginalOrder', async () => {
  const s = await controllerHarness(), old = spans(s), before = s.anchor.outerHTML;
  try {
    await s.controller.start(); const fresh = surface(), originalNew = spans(fresh);
    s.descriptionElement.replaceChildren(...fresh.descriptionElement.childNodes);
    await s.controller.scan(); await settle();
    sameNodes(spans(s), [originalNew[0], originalNew[2], originalNew[1]]); assert.ok(old.every(span => !span.isConnected));
    await s.controller.setEnabled(false); sameNodes(spans(s), originalNew); assert.equal(s.anchor.outerHTML, before);
  } finally { s.controller.dispose(); }
});
// Scenario: a selected patch changes after a translated build tooltip was pinned.
// Purpose: restore original nodes when native evidence becomes incompatible.
test('InterT90_patchChangeRestoresOriginalTooltipNodes', async () => {
  const s = await controllerHarness('build'), region = s.document.createElement('section');
  const heading = s.document.createElement('h2'); heading.textContent = 'Talent Tree Patch';
  const button = s.document.createElement('button'); button.className = 'bg-primary/20'; button.textContent = 'Patch A';
  region.append(heading, button); s.parent.append(region); const before = s.anchor.outerHTML;
  try {
    await s.controller.start(); assert.equal(s.controller.getState().status, 'ready');
    button.textContent = 'Patch B'; await s.controller.scan(); await settle();
    assert.equal(s.controller.getState().status, 'original'); assert.equal(s.anchor.outerHTML, before);
  } finally { s.controller.dispose(); }
});
