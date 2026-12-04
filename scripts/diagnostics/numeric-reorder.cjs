'use strict';
// Offline acceptance audit. Inputs and classifications follow tests/inv2/audit.cjs;
// unlike that historical browser diagnostic this script has no Playwright dependency.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { source, surface } = require('../../tests/helpers/numeric-reorder.cjs');
const presentation = require('../../extension/shared/presentation.js');
const view = require('../../extension/shared/view-model.js');
const { createDomAdapter } = require('../../extension/shared/dom-adapter.js');
const root = path.resolve(__dirname, '../..');
const numeric = text => [...String(text ?? '').matchAll(/[+-]?\d+(?:\.\d+)?%?/g)].map(m => m[0]);
function classify(en, zh) {
  const a = numeric(en), b = numeric(zh);
  const same = JSON.stringify(a) === JSON.stringify(b);
  const multiset = JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());
  const repeated = new Set(a).size < a.length || new Set(b).size < b.length;
  return { category: repeated ? 'D' : !multiset ? 'C' : same ? 'A' : 'B',
    relation: same ? 'same-sequence' : multiset ? 'same-multiset' : 'different-multiset' };
}
// This is inv2's diagnostic expansion, never a production value selector.
function expand(text, item, locale, items) {
  const unresolved = [];
  const expanded = String(text ?? '').replace(/\{([^}:]+)(?::([^}]+))?\}/g, (token, key, format) => {
    const p = item.values.params[key];
    if (!p || p.unknown || (format && format !== '%s')) { unresolved.push({ key, reason: 'missing-unknown-or-format' }); return token; }
    let value = p.value;
    if (Array.isArray(value)) {
      if (value.length && value.every(x => x === value[0])) value = value[0];
      else { unresolved.push({ key, reason: 'multiple-values-no-approved-selection' }); return token; }
    }
    if (typeof value === 'string' && value.startsWith('loc_')) {
      const names = [...new Set(items.filter(x => x.source?.text?.keys?.name === value).map(x => x.name[locale]).filter(Boolean))];
      if (names.length === 1) return names[0];
      unresolved.push({ key, reason: 'localization-key-unresolved' }); return token;
    }
    if (!['number', 'string', 'boolean'].includes(typeof value)) { unresolved.push({ key, reason: 'non-scalar' }); return token; }
    return String(value) + (p.unit === 'percent' ? '%' : '');
  });
  return { text: expanded, unresolved };
}
function coloredPlan(item, items) {
  const parts = [], params = [];
  let last = 0;
  // Like inv2's synthetic website, color literal numbers as well as substituted
  // parameters. Extra numeric spans are deliberately refused by the positional contract.
  for (const match of String(item.official.en ?? '').matchAll(/\{[^{}]*\}|[+-]?\d+(?:\.\d+)?%?/g)) {
    parts.push(item.official.en.slice(last, match.index));
    params.push({ display: match[0].startsWith('{') ? expand(match[0], item, 'en', items).text : match[0] });
    last = match.index + match[0].length;
  }
  parts.push(String(item.official.en ?? '').slice(last));
  return { parts, params };
}
function inventory(items) {
  const tokens = {}, parameters = {};
  for (const item of items) {
    for (const template of Object.values(item.official)) for (const [token] of String(template).matchAll(/\{[^{}]*\}/g)) tokens[token] = (tokens[token] || 0) + 1;
    for (const param of Object.values(item.values.params)) {
      const kind = (param.unit || 'none') + '/' + (param.unknown ? 'unknown' : Array.isArray(param.value) ? 'array' : typeof param.value);
      parameters[kind] = (parameters[kind] || 0) + 1;
    }
  }
  return { tokens, parameters, supportedKeys: [...new Set(Object.keys(tokens).flatMap(token => /^\{([a-z0-9_]+):%s\}$/.exec(token)?.slice(1) || []))].sort(),
    rejectedForms: Object.keys(tokens).filter(token => !/^\{[a-z0-9_]+:%s\}$/.test(token)) };
}
function simulate() {
  const items = source.documents.skills.items;
  const previous = new Map(require('../../tests/inv2/audit-results.json').rows.map(row => [row.id, row]));
  const rows = items.map(item => {
    const en = expand(item.official.en, item, 'en', items), zh = expand(item.official.zh, item, 'zh', items);
    const category = en.unresolved.length || zh.unresolved.length ? 'unanswered' : classify(en.text, zh.text).category;
    assert.equal(category, previous.get(item.id).numeric.category);
    const resolution = view.resolveSkillDescription(item), model = presentation.buildSkillViewModels({ ...source, documents: { ...source.documents, skills: { items: [item] } } })[0];
    const surfaces = ['card', 'detail', 'tooltip', 'build'].map(kind => {
      const s = surface(kind, { item, plan: coloredPlan(item, items) }), adapter = createDomAdapter(s);
      const slots = adapter.collectSkillSlots(s.document); assert.equal(slots.length, 1);
      const before = s.anchor.outerHTML, spans = s.descriptionElement.querySelectorAll('span');
      const record = adapter.applySkill(slots[0], model);
      const success = !!record && resolution.status === 'resolved' && s.descriptionElement.textContent === resolution.chinese.text;
      if (success) {
        assert.equal(s.descriptionElement.querySelectorAll('span').length, spans.length);
        assert.ok(s.descriptionElement.querySelectorAll('span').every(span => spans.includes(span)));
      } else assert.equal(s.anchor.outerHTML, before);
      adapter.restore(record); assert.equal(s.anchor.outerHTML, before);
      return { kind, status: success ? 'translated' : 'original', reason: success ? null : resolution.reason || 'dom-parameter-layout-mismatch' };
    });
    assert.ok(surfaces.every(s => s.status === surfaces[0].status));
    if (category === 'C' || category === 'unanswered') assert.equal(surfaces[0].status, 'original');
    return { id: item.id, name: item.name.en, category, ...surfaces[0], surfaces,
      english: en.text, chinese: resolution.status === 'resolved' ? resolution.chinese.text : null,
      inputUniquelyExpanded: category !== 'unanswered' };
  });
  const counts = {};
  for (const category of ['A', 'B', 'C', 'D', 'unanswered']) {
    const selected = rows.filter(row => row.category === category), original = selected.filter(row => row.status === 'original');
    counts[category] = { total: selected.length, translated: selected.length - original.length, original: original.length,
      reasons: Object.fromEntries([...new Set(original.map(row => row.reason))].map(reason => [reason, original.filter(row => row.reason === reason).length])) };
  }
  assert.deepEqual(Object.values(counts).map(c => c.total), [419, 41, 1, 69, 88]);
  return { counts, rows };
}
function compareLegacy(baselineRoot, realSnapshot) {
  const beforePresentation = require(path.join(baselineRoot, 'extension/shared/presentation.js'));
  const beforeAdapter = require(path.join(baselineRoot, 'extension/shared/dom-adapter.js'));
  const sets = [require('../../tests/helpers/source-data-display.cjs').snapshot(),
    (() => { const { current, ...documents } = require('../../tests/helpers/source-data-fixture-11.cjs').fixture11(); return require('../../extension/shared/source-data-contract.js').validateSnapshot({ current, documents }); })(), realSnapshot];
  const compared = { names: 0, skillDescriptions: 0, weapons: 0, blessings: 0, weaponPanels: 0, blessingReaders: 0 }, differences = [];
  function equal(kind, id, a, b) { compared[kind]++; if (JSON.stringify(a) !== JSON.stringify(b)) differences.push({ kind, id, before: a, after: b }); }
  for (const [setIndex, snapshot] of sets.entries()) {
    const oldSkills = beforePresentation.buildSkillViewModels(snapshot), newSkills = presentation.buildSkillViewModels(snapshot);
    oldSkills.forEach((old, index) => {
      const now = newSkills[index], item = snapshot.documents.skills.items[index];
      equal('names', setIndex + ':' + old.id, old.translatedName, now.translatedName);
      // Preserve every formerly renderable two-paragraph description, including
      // literal numeric spans and inline errata. Compare full rendered markup.
      if (!old.translatedDescription || item.official.en?.split('\n\n').length !== 2) return;
      const outputs = [[beforeAdapter, old], [{ createDomAdapter }, now]].map(([api, model]) => {
        const s = surface('detail', { item, legacy: true }), adapter = api.createDomAdapter(s);
        const slot = adapter.collectSkillSlots(s.document)[0]; assert.ok(slot);
        adapter.applySkill(slot, model); return s.anchor.outerHTML;
      });
      equal('skillDescriptions', setIndex + ':' + old.id, ...outputs);
    });
    const oldWeapons = beforePresentation.buildWeaponFamilyViewModels(snapshot), newWeapons = presentation.buildWeaponFamilyViewModels(snapshot);
    oldWeapons.forEach((family, index) => {
      family.marks.forEach((mark, markIndex) => equal('weapons', setIndex + ':' + mark.id, mark, newWeapons[index].marks[markIndex]));
      family.marks.forEach((mark, markIndex) => {
        const document = surface().document;
        equal('weaponPanels', setIndex + ':' + mark.id,
          beforeAdapter.makeWeaponPanel(document, family, mark).outerHTML,
          require('../../extension/shared/dom-adapter.js').makeWeaponPanel(document, newWeapons[index], newWeapons[index].marks[markIndex]).outerHTML);
      });
    });
    const oldBlessings = beforePresentation.buildBlessingViewModels(snapshot), newBlessings = presentation.buildBlessingViewModels(snapshot);
    oldBlessings.forEach((blessing, index) => equal('blessings', setIndex + ':' + blessing.id + ':' + blessing.tier, blessing, newBlessings[index]));
    const readers = [beforeAdapter, { createDomAdapter }].map((api, index) => {
      const document = surface().document;
      return api.createDomAdapter({ document }).createBlessingReader(index ? newBlessings : oldBlessings);
    });
    const selected = new Set();
    oldBlessings.forEach(blessing => {
      if (selected.has(blessing.id)) return;
      const index = selected.size; selected.add(blessing.id);
      for (const reader of readers) { const select = reader.element.querySelector('select'); select.value = String(index); select.fire('change'); }
      equal('blessingReaders', setIndex + ':' + blessing.id, readers[0].element.outerHTML, readers[1].element.outerHTML);
    });
    for (const reader of readers) reader.dispose();
  }
  assert.equal(differences.length, 0, 'legacy outputs must be identical');
  return { compared, differences };
}
function main() {
  const [output, baselineRoot, snapshotPath, validationDirectory] = process.argv.slice(2);
  if (!output || !baselineRoot || !snapshotPath) throw Error('Usage: node scripts/diagnostics/numeric-reorder.cjs <output.json> <baseline-root> <real-snapshot.json>');
  const realSnapshot = JSON.parse(fs.readFileSync(snapshotPath)); assert.deepEqual(realSnapshot.identity, source.identity);
  const sha256 = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
  assert.equal(sha256(realSnapshot.documents.skills.items.map(item => [item.id, item.name, item.official, item.values.params])),
    sha256(source.documents.skills.items.map(item => [item.id, item.name, item.official, item.values.params])));
  const result = { generatedAt: new Date().toISOString(), identity: source.identity,
    assumptions: ['Synthetic zero-BR DOM on all four supported surfaces; literal numbers and parameter expansions use colored spans, following inv2.',
      'Unresolved values remain literal diagnostic placeholders; no rank, localization or array selection is inferred.',
      'Tooltip and detail wrappers are contract-based simulations, not captured live DOM.',
      'Legacy comparison uses the immutable HEAD archive, real validated 1.13.4 documents and two repository display fixtures.'],
    inventory: inventory(source.documents.skills.items), ...simulate(), legacy: compareLegacy(baselineRoot, realSnapshot),
    realData: { counts: Object.fromEntries(Object.entries(realSnapshot.documents).map(([key, document]) => [key, document.items.length])), requests: realSnapshot.requests },
    newTests: validationDirectory ? [...fs.readFileSync(path.join(validationDirectory, 'new-tests.log'), 'utf8').matchAll(/^ok \d+ - ([^\r\n]+)/gm)].map(m => m[1]) : [],
    ...(validationDirectory ? {
      standardSuites: JSON.parse(fs.readFileSync(path.join(validationDirectory, 'suite-comparison.json'))),
      mutations: JSON.parse(fs.readFileSync(path.join(validationDirectory, 'mutations.json'))),
      release: JSON.parse(fs.readFileSync(path.join(validationDirectory, 'release-verification.json')))
    } : {}) };
  fs.writeFileSync(output, JSON.stringify(result, null, 2) + '\n');
}
if (require.main === module) main();
module.exports = { classify, expand, coloredPlan, inventory, simulate, compareLegacy };
