const test = require('node:test');
const assert = require('node:assert/strict');
const {fixture11} = require('../helpers/source-data-fixture-11.cjs');
const contract = require('../../extension/shared/source-data-contract.js');
const view = require('../../extension/shared/view-model.js');
function data(version = '1.3.0') { const x = fixture11(); for (const d of Object.values(x)) d.schemaVersion = version; return x; }
function validate(x) { const {current, ...documents} = x; return contract.validateSnapshot({current, documents}); }
const loc = {path: 'x.lua', line: 1}, ref = 'x.lua#foo.bar', hash = 'a'.repeat(64);
const numeric = () => ({locale: 'zh', official: '舊', corrected: '新', valueRefs: ['/params/x'], sources: [loc]});
const text = () => ({kind: 'text', locale: 'zh', official: '舊說明', corrected: '新說明', sources: [loc]});
const rejects = (x, label) => assert.throws(() => validate(x), {code: 'SOURCE_DATA_INVALID'}, label);

// Scenario: Schema 1.3.0 documents carry the 1.2.0 citation fields. Purpose: Keep 1.2.0 features valid after the version bump.
test('UnitT90_schema_1_3_0_keeps_1_2_0_fields', () => {
  assert.ok(contract.SCHEMA_VERSIONS.includes('1.3.0'));
  const x = data(), skill = x.skills.items[0], blessing = x.blessings.items[0];
  skill.values.mechanics = {'buff.x': {value: 1}};
  skill.source.valueSources = {'/mechanics/buff.x': [loc]};
  skill.source.codeRefs = {[ref]: {path: 'x.lua', symbol: 'foo.bar', sha256: hash}};
  skill.citations = [{section: 'effect', text: 'text', codeRefs: [ref], valueRefs: []}];
  blessing.values.tiers[0].mechanics = {x: {value: 1}};
  skill.errata = [numeric(), {...numeric(), kind: 'numeric'}];
  assert.doesNotThrow(() => validate(x));
});

// Scenario: Skills and blessings carry text errata without valueRefs. Purpose: Accept the 1.3.0 text erratum shape.
test('UnitT91_schema_1_3_0_accepts_text_errata', () => {
  const x = data();
  x.skills.items[0].errata = [text(), {...text(), valueRefs: []}, {...text(), anchor: {field: 'official', locale: 'zh', text: '說明', occurrence: 1}}];
  x.blessings.items[0].errata = [{...text(), locale: 'en', official: 'old', corrected: 'new'}];
  assert.doesNotThrow(() => validate(x));
});

// Scenario: Text errata or erratum kinds are malformed or appear before 1.3.0. Purpose: Reject each invalid shape on its own.
test('UnitT92_schema_1_3_0_rejects_invalid_errata_kinds', () => {
  const cases = [
    ['empty text official', x => { x.skills.items[0].errata = [{...text(), official: ''}]; }],
    ['empty text corrected', x => { x.skills.items[0].errata = [{...text(), corrected: ''}]; }],
    ['unknown kind', x => { x.skills.items[0].errata = [{...text(), kind: 'prose'}]; }],
    ['numeric kind without valueRefs', x => { const e = {...numeric(), kind: 'numeric'}; delete e.valueRefs; x.skills.items[0].errata = [e]; }],
    ['missing kind without valueRefs', x => { const e = numeric(); delete e.valueRefs; x.skills.items[0].errata = [e]; }],
    ['bad text valueRef', x => { x.skills.items[0].errata = [{...text(), valueRefs: ['bad']}]; }],
    ['text without sources', x => { const e = text(); delete e.sources; x.skills.items[0].errata = [e]; }],
    ['unknown key', x => { x.skills.items[0].errata = [{...text(), extra: 1}]; }]
  ];
  for (const [label, mutate] of cases) { const x = data(); mutate(x); rejects(x, label); }
  for (const version of ['1.0.0', '1.1.0', '1.2.0']) {
    const x = data(version); x.skills.items[0].errata = [{...numeric(), kind: 'numeric'}]; rejects(x, version + ' kind');
    const y = data(version); y.skills.items[0].errata = [text()]; rejects(y, version + ' text');
  }
});

// Scenario: A text erratum is projected with and without a matching anchor. Purpose: Show the corrected wording, not an official -> corrected swap.
test('UnitT93_text_errata_show_corrected_text', () => {
  const x = data(), item = x.skills.items[0];
  item.errata = [text(), numeric()];
  validate(x);
  assert.deepEqual(view.projectItem(item, x).errata, ['新說明', '舊 → 新']);
  // validateSnapshot freezes its input, so the anchored case uses a fresh document set.
  const y = data(), anchored = y.skills.items[0];
  anchored.official.zh = '這是舊說明';
  anchored.errata = [{...text(), anchor: {field: 'official', locale: 'zh', text: '舊說明', occurrence: 1}}];
  validate(y);
  const model = view.projectItem(anchored, y);
  assert.deepEqual(model.errata, []);
  assert.equal(model.anchoredErrata.length, 1);
  assert.equal(model.anchoredErrata[0].corrected, '新說明');
  assert.equal(model.anchoredErrata[0].fallback, '新說明');
});

// Scenario: A text erratum is marked as an unverified community claim. Purpose: Accept verification only as 'unverified' on text errata.
test('UnitT94_schema_1_3_0_unverified_text_errata', () => {
  const x = data();
  x.skills.items[0].errata = [{...text(), verification: 'unverified'}];
  x.blessings.items[0].errata = [{...text(), verification: 'unverified', anchor: {field: 'official', locale: 'zh', text: '說明', occurrence: 1}}];
  assert.doesNotThrow(() => validate(x));
  const cases = [
    ['numeric verification', x => { x.skills.items[0].errata = [{...numeric(), verification: 'unverified'}]; }],
    ['numeric kind verification', x => { x.skills.items[0].errata = [{...numeric(), kind: 'numeric', verification: 'unverified'}]; }],
    ['verified value', x => { x.skills.items[0].errata = [{...text(), verification: 'verified'}]; }],
    ['empty value', x => { x.skills.items[0].errata = [{...text(), verification: ''}]; }],
    ['null value', x => { x.skills.items[0].errata = [{...text(), verification: null}]; }]
  ];
  for (const [label, mutate] of cases) { const y = data(); mutate(y); rejects(y, label); }
  const old = data('1.2.0'); old.skills.items[0].errata = [{...numeric(), verification: 'unverified'}]; rejects(old, '1.2.0 verification');
});

// Scenario: An unverified text erratum is projected with and without an anchor. Purpose: Label the corrected wording so users see it is unverified.
test('UnitT95_unverified_text_errata_are_labelled', () => {
  const x = data(), item = x.skills.items[0];
  item.errata = [{...text(), verification: 'unverified'}, text()];
  validate(x);
  assert.deepEqual(view.projectItem(item, x).errata, ['新說明（數值未經自動比對）', '新說明']);
  const y = data(), anchored = y.skills.items[0];
  anchored.official.zh = '這是舊說明';
  anchored.errata = [{...text(), verification: 'unverified', anchor: {field: 'official', locale: 'zh', text: '舊說明', occurrence: 1}}];
  validate(y);
  const model = view.projectItem(anchored, y);
  assert.equal(model.anchoredErrata[0].corrected, '新說明（數值未經自動比對）');
  assert.equal(model.anchoredErrata[0].fallback, '新說明（數值未經自動比對）');
});
