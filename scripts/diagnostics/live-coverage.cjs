'use strict';
// Acceptance inputs are captured website HTML, never templates expanded into DOM.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { fixture, source, surface, run } = require('../../tests/helpers/live-coverage.cjs');
function count(values) { const result = {}; for (const value of values) result[value] = (result[value] || 0) + 1; return result; }
async function audit(root = path.resolve(__dirname, '../..')) {
  root = path.resolve(root);
  const view = require(path.join(root, 'extension/shared/view-model.js'));
  const presentation = require(path.join(root, 'extension/shared/presentation.js'));
  const { createDomAdapter } = require(path.join(root, 'extension/shared/dom-adapter.js'));
  const models = presentation.buildSkillViewModels(source);
  const result = await run(root);
  const rows = fixture.rows.map((row, index) => {
    const s = surface(row), out = result.outputs[index];
    const spans = s.descriptionElement.querySelectorAll('span').map(n => n.textContent);
    const breaks = s.descriptionElement.querySelectorAll('br').length;
    const matching = source.documents.skills.items.filter(i => i.key === row.talentId && i.name.en === row.name);
    const byKey = source.documents.skills.items.filter(i => i.key === row.talentId);
    const item = matching.length === 1 ? matching[0] : byKey.length === 1 ? byKey[0] : null;
    const model = item && models.find(m => m.id === item.id);
    const resolution = model?.descriptionResolution;
    const nameTranslated = out.name !== row.name;
    const descriptionTranslated = out.description !== s.descriptionElement.textContent;
    const applicable = [];
    if (!item) applicable.push(byKey.length ? 'ambiguous-source-record' : 'no-matching-record');
    if (item && item.name.en !== row.name) applicable.push('name-template-unresolved');
    if (spans.some(t => /^[+\-−–]/.test(t))) applicable.push('sign-prefix');
    if (spans.some(t => /^[-−–]/.test(t))) applicable.push('negative-prefix');
    if (breaks > 2) applicable.push('multi-paragraph-br');
    if (breaks === 2) applicable.push('two-paragraph-br');
    const parameters = Object.entries(item?.values.params || {}).filter(([key]) => (item.official.en || '').includes('{' + key + ':'));
    // Collect every failing token independently, including errors hidden behind
    // an earlier unresolved name in the sentence's fail-closed resolver.
    const tokenFailures = item ? [...new Set(Object.values(item.official).flatMap(text => text?.match(/\{[^{}]*\}/g) || []))].flatMap(token => {
      const check = view.resolveSkillDescription({ ...item, official: { en:token, zh:token } }, source.documents);
      return check.status === 'resolved' ? [] : [{ token, reason:check.reason }];
    }) : [];
    if (parameters.some(([,p]) => typeof p.value === 'string')) applicable.push('name-type-parameter');
    if (parameters.some(([,p]) => p.unknown)) applicable.push('unknown-parameter');
    if (parameters.some(([,p]) => Array.isArray(p.value))) applicable.push('multiple-values');
    if (resolution?.reason) applicable.push(resolution.reason);
    applicable.push(...tokenFailures.map(row => row.reason));
    if (!descriptionTranslated && !applicable.length) applicable.push('value-mismatch');
    // Preserve overlapping features separately from unresolved reasons.
    const adapter = createDomAdapter(s), slots = adapter.collectSkillSlots(s.document);
    const candidateCount = slots[0] ? presentation.findMatchingModels(models, adapter.observe(slots[0]), presentation.matchesSkillObservation).length : 0;
    let firstFailure = null;
    if (!descriptionTranslated) {
      firstFailure = !slots.length ? (breaks > 2 && !(breaks % 2) ? 'multi-paragraph-br' : breaks ? 'unsupported-br-layout' : 'unsupported-dom-shape')
        : !item ? (byKey.length ? 'ambiguous-source-record' : 'no-matching-record')
        : item.name.en !== row.name ? 'name-template-unresolved'
          : nameTranslated && breaks === 2 ? 'legacy-two-br-preserved'
            : resolution?.reason || (breaks % 2 ? 'unsupported-br-layout'
              : breaks / 2 + 1 !== item.official.en.split('\n\n').length ? 'paragraph-count-mismatch'
                : applicable.includes('negative-prefix') ? 'negative-prefix'
                  : applicable.includes('sign-prefix') ? 'sign-prefix' : 'literal-layout-mismatch');
    }
    const reasons = descriptionTranslated ? [] : [...new Set([firstFailure, ...applicable])];
    return { id: row.id, sourceId: item?.id || null, talentId: row.talentId, name: row.name,
      nameTranslated, descriptionTranslated, firstFailure, reasons,
      failureStage: descriptionTranslated ? null : !slots.length ? 'dom-shape' : !candidateCount ? 'identity-match' : candidateCount > 1 ? 'ambiguous-model' : 'write-plan',
      features: { signPrefix: spans.some(t => /^[+\-−–]/.test(t)), breaks },
      nameCouldTranslateIndependently: !descriptionTranslated && !!model?.translatedName,
      nodeSummary: s.descriptionElement.childNodes.map(n => n.nodeType === 3 ? { text: n.nodeValue } : { tag: n.tagName, text: n.textContent, attributes: n.attributes }),
      parameters: parameters.map(([key,p]) => ({ key, ...p, exactNameMatches: typeof p.value === 'string'
        ? [...source.documents.skills.items, ...source.documents.terms.items].filter(i => i.name.en === p.value || i.source?.text?.keys?.name === p.value).map(i => ({ id:i.id, name:i.name })) : undefined })),
      tokenFailures, sourceCandidates: byKey.map(i => ({ id: i.id, name: i.name })), templates: item?.official || null, output: out };
  });
  const failures = rows.filter(r => !r.descriptionTranslated);
  const noSignNoBreak = failures.filter(r => !r.features.signPrefix && !r.features.breaks);
  return { generatedAt: new Date().toISOString(), provenance: fixture.provenance, identity: source.identity,
    counts: { total: rows.length, names: rows.filter(r => r.nameTranslated).length, descriptions: rows.filter(r => r.descriptionTranslated).length,
      originalDescriptions: failures.length, nameCouldTranslateIndependently: rows.filter(r => r.nameCouldTranslateIndependently).length },
    firstFailureCounts: count(failures.map(r => r.firstFailure)), reasonCounts: count(failures.flatMap(r => r.reasons)),
    noSignNoBreak: { count: noSignNoBreak.length, reasons: count(noSignNoBreak.flatMap(r => r.reasons)), ids: noSignNoBreak.map(r => r.id) },
    missingSourceRecords: rows.filter(r => !r.sourceCandidates.length).map(r => ({ id: r.id, name: r.name, talentId: r.talentId })),
    websiteNamesWithoutExactSourceName: rows.filter(r => r.sourceCandidates.length && !r.sourceCandidates.some(i => i.name.en === r.name))
      .map(r => ({ id:r.id, name:r.name, sourceCandidates:r.sourceCandidates })),
    missingNameReferences: [...new Set(rows.flatMap(r => r.parameters.filter(p => typeof p.value === 'string' && !p.exactNameMatches.length).map(p => p.value)))].map(value => ({
      value, affectedRows: rows.filter(r => r.parameters.some(p => p.value === value)).map(r => ({ id:r.id, name:r.name }))
    })),
    negativePrefixAudit: rows.filter(r => r.nodeSummary.some(n => n.tag === 'SPAN' && /^[-−–]/.test(n.text))).map(r => {
      const spans = r.nodeSummary.filter(n => n.tag === 'SPAN').map(n => n.text);
      const tokens = [...String(r.templates?.en || '').matchAll(/\{([^}:]+)(?::[^}]+)?\}/g)];
      return { id:r.id, name:r.name, spans, parameters:r.parameters, templates:r.templates,
        bindings: spans.flatMap((text,index) => {
          if (!/^[-−–]/.test(text)) return [];
          const key = tokens.length === spans.length ? tokens[index]?.[1] : null;
          return [{ text, key, dataValue:r.parameters.find(p => p.key === key)?.value ?? null }];
        }), decision:'資料負值維持既有比對；資料正值不接受負號，中文模板的減少／提高／變為方向未有逐參數可驗證依據。' };
    }), rows };
}
async function main() {
  const [output, root, baselinePath] = process.argv.slice(2);
  if (!output) throw Error('Usage: node scripts/diagnostics/live-coverage.cjs <output.json> [code-root] [baseline.json]');
  const result = await audit(root);
  if (baselinePath) {
    const before = JSON.parse(fs.readFileSync(baselinePath));
    const regressions = before.rows.filter((r,i) => (r.nameTranslated || r.descriptionTranslated) && JSON.stringify(r.output) !== JSON.stringify(result.rows[i].output));
    result.comparison = { additionalNames: result.counts.names - before.counts.names, additionalDescriptions: result.counts.descriptions - before.counts.descriptions,
      regressions: regressions.map(r => ({id:r.id,name:r.name})) };
    assert.equal(regressions.length, 0, 'every baseline translated output must remain byte-identical');
  }
  fs.writeFileSync(output, JSON.stringify(result, null, 2) + '\n');
  console.log(JSON.stringify({ counts: result.counts, reasons: result.reasonCounts, noSignNoBreak: result.noSignNoBreak.count, missingSourceRecords: result.missingSourceRecords, comparison: result.comparison }));
}
if (require.main === module) main().catch(error => { console.error(error); process.exitCode = 1; });
module.exports = { audit };
