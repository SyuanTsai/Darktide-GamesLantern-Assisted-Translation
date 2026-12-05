'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { fixture, source, surface, controllerFor, run } = require('../helpers/live-coverage.cjs');
const { createDomAdapter } = require('../../extension/shared/dom-adapter.js');
const presentation = require('../../extension/shared/presentation.js');
const view = require('../../extension/shared/view-model.js');
const { createDocument, parseFixture } = require('../helpers/skill-dom.cjs');
const row = name => structuredClone(fixture.rows.find(r => r.name === name));
const item = name => structuredClone(source.documents.skills.items.find(r => r.name.en === name));
function modelFor(i, extra = []) {
  return presentation.buildSkillViewModels({ ...source, documents: { ...source.documents, skills: { items: [i, ...extra] }, terms: { items: [] } } })[0];
}
function apply(r, i, extra) {
  const s = surface(r), adapter = createDomAdapter(s), before = s.anchor.outerHTML;
  const slot = adapter.collectSkillSlots(s.document)[0];
  const record = slot ? adapter.applySkill(slot, modelFor(i, extra)) : null;
  return { s, adapter, before, record };
}
// Scenario: captured +15% differs only by the website's positive prefix.
// Purpose: translate and retain the actual signed span and exact original nodes.
test('InterT10_realPositivePrefixPreservesWebsiteSpanAndRestores', () => {
  const result = apply(row('A Tertium Welcome'), item('A Tertium Welcome'));
  assert.ok(result.record); assert.equal(result.s.descriptionElement.querySelector('span').textContent, '+15%');
  assert.equal(result.s.descriptionElement.textContent, '對每次攻擊命中的第一個敵人造成的近戰傷害提高+15%。');
  result.adapter.restore(result.record); assert.equal(result.s.anchor.outerHTML, result.before);
});
const invalid = [
  ['wrongMagnitude', r => { r.descriptionHtml = r.descriptionHtml.replace('+15%', '+16%'); }],
  ['positivePrefixOnNegativeData', () => {}, i => { i.values.params.damage.value = -15; }],
  ['negativePrefixOnPositiveData', r => { r.descriptionHtml = r.descriptionHtml.replace('+15%', '-15%'); }],
  ['unicodeMinusOnPositiveData', r => { r.descriptionHtml = r.descriptionHtml.replace('+15%', '−15%'); }],
  ['doublePositivePrefix', r => { r.descriptionHtml = r.descriptionHtml.replace('+15%', '++15%'); }],
  ['wrongColor', r => { r.descriptionHtml = r.descriptionHtml.replace('226,199,126', '1,2,3'); }],
  ['unknownElement', r => { r.descriptionHtml += '<b>extra</b>'; }],
  ['unsafeFinalText', () => {}, i => { i.official.zh += '<'; }]
];
for (const [index, [name, changeRow, changeItem]] of invalid.entries()) {
  // Scenario: a captured valid signed card violates exactly one condition.
  // Purpose: refuse the complete card without partial title or description writes.
  test(`UnitT${20 + index}_${name}RejectsWholeCard`, () => {
    const r = row('A Tertium Welcome'), i = item(r.name); changeRow(r); changeItem?.(i);
    const result = apply(r, i); assert.equal(result.record === null, true); assert.equal(result.s.anchor.outerHTML, result.before);
    // An authoritative ID bypasses text identity, never the positional guards.
    const s = surface(r), adapter = createDomAdapter(s);
    const forcedSlot = { ...s, gameslanternId: 'test-authoritative-id' };
    assert.equal(adapter.applySkill(forcedSlot, { ...modelFor(i), aliases: { ids: ['test-authoritative-id'] } }) === null, true);
  });
}
function paragraphs() {
  const r = row("Vulture's Mark");
  return { r, i: item(r.name), extra: [] };
}
// Scenario: three captured paragraphs have two real BR/newline separators.
// Purpose: reorder spans only within each paragraph and preserve every separator node.
test('InterT40_realMultipleParagraphsPreserveBrWhitespaceAndIdentity', () => {
  const { r, i, extra } = paragraphs();
  const s = surface(r), adapter = createDomAdapter(s), before = s.anchor.outerHTML;
  const original = [...s.descriptionElement.childNodes], spans = s.descriptionElement.querySelectorAll('span');
  const record = adapter.applySkill(adapter.collectSkillSlots(s.document)[0], modelFor(i, extra)); assert.ok(record);
  assert.equal(s.descriptionElement.querySelectorAll('br').length, 4);
  assert.ok(s.descriptionElement.querySelectorAll('span').every(span => spans.includes(span)));
  const separators = original.filter(n => n.tagName === 'BR' || (n.nodeType === 3 && /^\s*$/.test(n.nodeValue)));
  assert.ok(separators.every(n => s.descriptionElement.childNodes.includes(n)));
  adapter.restore(record); assert.equal(s.anchor.outerHTML, before);
  assert.ok(original.every((n,index) => s.descriptionElement.childNodes[index] === n));
});
for (const [index, name] of ['paragraphCount', 'nonWhitespaceSeparator'].entries()) {
  // Scenario: one paragraph count or one separator text differs from valid input.
  // Purpose: reject the whole multi-paragraph plan before any write.
  test(`UnitT${41 + index}_${name}RejectsWholeCard`, () => {
    const { r, i, extra } = paragraphs();
    if (!index) i.official.zh = i.official.zh.replace('\n\n', '');
    else r.descriptionHtml = r.descriptionHtml.replace('<br />\n<br />', '<br />X<br />');
    if (!index) assert.equal(modelFor(i, extra).descriptionResolution.reason, 'paragraph-count-mismatch');
    const result = apply(r, i, extra); assert.equal(result.record === null, true); assert.equal(result.s.anchor.outerHTML, result.before);
    const s = surface(r), adapter = createDomAdapter(s);
    assert.equal(adapter.applySkill({ ...s, gameslanternId: 'test-id' }, { ...modelFor(i, extra), aliases: { ids: ['test-id'] } }) === null, true);
  });
}
function named() {
  const r = row('Adrenaline Unbound'), i = item(r.name);
  const ref = item('Adrenaline Frenzy');
  i.values.params.frenzy = { value:ref.name.en };
  const key = Object.keys(i.values.params).find(k => typeof i.values.params[k].value === 'string' && k !== 'frenzy');
  i.official.en = i.official.en.replace('{' + key + ':%s}', '{frenzy:%s}');
  i.official.zh = i.official.zh.replace('{' + key + ':%s}', '{frenzy:%s}');
  return { r, i, ref };
}
// Scenario: a named span exactly matches one safe record in the supplied documents.
// Purpose: use the exact Chinese name and retain the native span element.
test('InterT50_exactUniqueNameTranslatesInExistingSpan', () => {
  const { r, i, ref } = named();
  const result = apply(r, i, [ref]); assert.ok(result.record);
  assert.equal(result.s.descriptionElement.querySelector('span').textContent, ref.name.zh);
  result.adapter.restore(result.record); assert.equal(result.s.anchor.outerHTML, result.before);
});
for (const [index,name] of ['missingName', 'duplicateName', 'unsafeName'].entries()) {
  // Scenario: the same name has no record, multiple records, or unsafe Chinese.
  // Purpose: prohibit guessing, collapsing duplicate records, and unsafe writes.
  test(`UnitT${51 + index}_${name}RejectsWholeCard`, () => {
    const { r, i, ref } = named();
    const extra = index === 0 ? [] : index === 1 ? [ref, {...ref,id:'duplicate'}] : [{...ref,name:{...ref.name,zh:'<unsafe>'}}];
    const result = apply(r, i, extra); assert.equal(result.record === null, true); assert.equal(result.s.anchor.outerHTML, result.before);
  });
}
// Scenario: exact localization-key lookup has one record but its English name is duplicated.
// Purpose: require name uniqueness independently of reference-key uniqueness.
test('UnitT55_localizationReferenceWithDuplicateEnglishNameRejects', () => {
  const r = row('Redoubled Zeal'), i = item(r.name), ref = item('Fury of the Faithful');
  const duplicate = { ...ref, id:'duplicate-name', source: { text: { keys: { name:'other-key' } } } };
  const result = apply(r, i, [ref,duplicate]); assert.equal(result.record === null, true);
});
// Scenario: a safe real source-key reference identifies one skill and one translated name.
// Purpose: prove production loc_ resolution uses Source Data without inventing a display name.
test('InterT56_realSourceNameReferenceResolvesExactly', () => {
  const r = row('Redoubled Zeal'), i = item(r.name), ref = item('Fury of the Faithful');
  const result = apply(r, i, [ref]); assert.ok(result.record);
  assert.equal(result.s.descriptionElement.querySelector('span').textContent, ref.name.zh);
});
// Scenario: all 618 raw HTML records enter presentation, adapter and controller.
// Purpose: require measured coverage and complete restoration without Playwright.
test('InterT60_allCapturedHtmlRunsFullControllerWithoutDependencies', async () => {
  const result = await run();
  const { createHash } = require('node:crypto');
  const baseline = require('../fixtures/website-ability-descriptions-baseline.json');
  assert.equal(fixture.rows.length, 618);
  assert.equal(result.outputs.filter((o,index) => o.name !== fixture.rows[index].name).length, 494);
  for (const row of baseline.rows) {
    const index = fixture.rows.findIndex(item => item.id === row.id);
    assert.equal(createHash('sha256').update(JSON.stringify(result.outputs[index])).digest('hex'), row.sha256, row.id + ' baseline text and HTML');
  }
});
// Scenario: Given the captured 618 abilities and an equivalent sharded skill index and set of verified detail documents.
// Purpose: Preserve the 494 names, 487 descriptions, HTML, and text node restoration through the on-demand renderer.
test('InterT62_按需單檔逐筆覆蓋與原站節點一致', async () => {
  const { createDomController } = require('../../extension/shared/dom-controller.js');
  const { createReleaseDatasetResolver } = require('../../extension/shared/production-dataset.js');
  const { runInBatches } = require('../helpers/live-coverage.cjs');
  const { items } = source.documents.skills;
  const index = { items: items.map((item, position) => ({ id: item.id, name: item.name,
    sourceNameKey: item.source?.text?.keys?.name ?? null, path: 'domains/skills/' + position + '.json' })) };
  const details = new Map(index.items.map((entry, position) => [entry.path, items[position]]));
  const initialized = [];
  const client = {
    async initialize(domain) {
      initialized.push(domain);
      return { status: 'ready', identity: source.identity, index, terms: source.documents.terms };
    },
    async getFile(path) { return { category: 'skills', items: [details.get(path)] }; }
  };
  const baseline = await runInBatches();
  const outputs = await runInBatches(document => createDomController({
    document, releaseResolver: createReleaseDatasetResolver({ client })
  }));
  assert.ok(initialized.length > 0 && initialized.every(domain => domain === 'skills'));
  assert.equal(outputs.filter((output, position) => output.name !== fixture.rows[position].name).length, 494);
  assert.equal(outputs.filter((output, position) => output.description !== surface(fixture.rows[position]).descriptionElement.textContent).length, 487);
  assert.deepEqual(outputs, baseline);
});
// Scenario: the signed real card is replaced by fresh English DOM during SPA rendering.
// Purpose: translate the new spans, toggle exactly, and restore them when the patch changes.
test('InterT65_signedCardSpaToggleAndPatchChangeRestoreNewNodes', async () => {
  const r = row('A Tertium Welcome'), s = surface(r), before = s.anchor.outerHTML;
  s.parent.id = 'darktide-build-editor';
  const controller = controllerFor(s.document);
  try {
    await controller.start(); assert.equal(controller.getState().status, 'ready');
    const fresh = surface(r), nodes = [...fresh.descriptionElement.childNodes];
    s.descriptionElement.replaceChildren(...nodes); await controller.scan();
    assert.equal(s.descriptionElement.querySelector('span'), nodes.find(n => n.tagName === 'SPAN'));
    await controller.setEnabled(false); assert.equal(s.anchor.outerHTML, before);
    await controller.setEnabled(true); assert.notEqual(s.anchor.outerHTML, before);
    const region = s.document.createElement('section'), heading = s.document.createElement('h2'), button = s.document.createElement('button');
    heading.textContent = 'Talent Tree Patch'; button.className = 'bg-primary/20'; button.textContent = 'incompatible patch';
    region.append(heading,button); s.parent.append(region); await controller.scan();
    assert.equal(controller.getState().status, 'original'); assert.equal(s.anchor.outerHTML, before);
    assert.ok(nodes.every((node,index) => s.descriptionElement.childNodes[index] === node));
  } finally { controller.dispose(); }
});
// Scenario: a nonempty template contains a blank paragraph.
// Purpose: return a stable refusal instead of throwing while parsing a paragraph.
test('UnitT66_emptyParagraphFailsClosed', () => {
  const i = item('Walk It Off'); i.official.en += '\n\n'; i.official.zh += '\n\n';
  assert.equal(view.resolveSkillDescription(i).status, 'untranslatable');
});
// Scenario: entity-encoded text and attributes are parsed from trusted HTML.
// Purpose: match browser decoding, including numeric and nonbreaking characters.
test('UnitT70_htmlEntitiesDecodeInTextAndStyle', () => {
  const d = createDocument(), root = d.createElement('div');
  parseFixture(d, '<span style="color: rgb(226,199,126);">&lt;&gt;&amp;&quot;&apos;&nbsp;&#65;&#x42;</span><br />\n', root);
  assert.equal(root.children[0].textContent, '<>&"\'\u00a0AB'); assert.equal(root.children[1].tagName, 'BR');
});
