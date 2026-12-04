'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { createDocument, parseFixture } = require('./skill-dom.cjs');
const { source, fixture } = require('./live-coverage.cjs');
const root = path.resolve(__dirname, '../..');
const html = fs.readFileSync(path.join(__dirname, '../fixtures/build-editor-real-2026-12-04.html'), 'utf8');
function surface(index = 0, row) {
  const document = createDocument('https://darktide.gameslantern.com/build-editor');
  parseFixture(document, html, document.body);
  const tips = document.querySelectorAll('div.fixed');
  const anchor = tips[index]; tips.forEach(tip => { if (tip !== anchor) tip.remove(); });
  const nameElement = anchor.querySelector('div.text-lg');
  const descriptionElement = anchor.querySelector('div.font-normal');
  if (row) {
    nameElement.textContent = row.name;
    descriptionElement.replaceChildren(); parseFixture(document, row.descriptionHtml, descriptionElement);
  }
  return { document, anchor, nameElement, descriptionElement };
}
function harness(s, apiRoot = root, snapshot = source, options = {}) {
  const api = name => require(path.join(apiRoot, 'extension/shared', name + '.js'));
  const adapter = api('dom-adapter').createDomAdapter(s);
  const provider = api('content-entry').createNativeEvidenceProvider({ ...s, adapter });
  const result = snapshot ? { status: 'ready', snapshot, identity: snapshot.identity } : { status: 'original', reason: 'no-compatible-data' };
  const resolver = api('production-dataset').createProductionDatasetResolver({ loadSnapshot: async () => result });
  const statuses = [];
  const controller = api('dom-controller').createDomController({ ...s, adapter, getNativeSnapshotBytes: provider,
    identityResolver: resolver, client: { initialize: async () => result }, onStatus: state => statuses.push(state), ...options });
  return { adapter, provider, resolver, controller, statuses, api, result };
}
async function audit(apiRoot = root) {
  const variants = [];
  for (const variant of ['empty', 'keystone', 'passive', 'both', 'appears-after-start', 'moving', 'ambiguous', 'whitespace-free', 'vue-span-attribute']) {
    const s = surface(variant === 'passive' ? 1 : 0);
    if (variant === 'both') {
      const second = surface(1); s.anchor.parentElement.append(second.anchor);
    }
    if (variant === 'ambiguous') {
      const button = s.document.createElement('button'); button.className = 'bg-primary/20'; button.textContent = 'other';
      s.document.querySelector('button').parentElement.append(button);
    }
    if (variant === 'vue-span-attribute') s.descriptionElement.querySelector('span').setAttribute('data-v-42e300c1', '');
    if (variant === 'whitespace-free') {
      const strip = n => { for (const c of [...n.childNodes]) if (c.nodeType === 3 && /^\s*$/.test(c.nodeValue)) c.remove(); else strip(c); }; strip(s.document);
    }
    const parent = s.anchor.parentElement;
    if (['empty','appears-after-start'].includes(variant)) s.anchor.remove();
    const h = harness(s, apiRoot), steps = {};
    const collect = async (name, action) => {
      try { const value = await action(); steps[name] = { ok: true, value }; return value; }
      catch (error) { steps[name] = { ok: false, error: error.message, stack: error.stack.split('\n').slice(0, 5) }; }
    };
    const slots = await collect('collectSkillSlots', () => h.adapter.collectSkillSlots(s.document));
    if (slots) steps.collectSkillSlots.value = slots.length;
    const observations = await collect('observe', () => (slots || []).map(slot => h.adapter.observe(slot)));
    const bytes = await collect('collectNativeSnapshotSerialization', () => h.provider());
    if (bytes) steps.collectNativeSnapshotSerialization.value = JSON.parse(new TextDecoder().decode(bytes));
    const parsed = await collect('parseNativeEvidence', () => h.api('production-dataset').parseNativeEvidence(bytes));
    await collect('hasExactSkill', () => (observations || []).map(observation => h.api('presentation').findMatchingModels(
      h.api('presentation').buildSkillViewModels(source), observation, h.api('presentation').matchesSkillObservation).length === 1));
    await collect('patch', () => h.adapter.selectedPatchLabel(s.document));
    const proof = await collect('resolve', () => h.resolver.resolve(bytes));
    await collect('pin', () => h.provider.pin(bytes));
    // Pin diagnosis uses its own provider so an empty pin cannot affect the actual controller.
    const actual = harness(s, apiRoot);
    let applyCalls = 0, writes = 0;
    const wrappedAdapter = { ...actual.adapter, applySkill(...args) { applyCalls++; const record = actual.adapter.applySkill(...args); if (record) writes++; return record; } };
    actual.controller.dispose();
    const flow = harness(s, apiRoot, source, { adapter: wrappedAdapter });
    await collect('start', () => flow.controller.start());
    const beforeAppearance = { ...flow.controller.getState() };
    if (variant === 'appears-after-start') { parent.append(s.anchor); await collect('rescanAfterAppearance', () => flow.controller.scan()); }
    if (variant === 'moving') for (let i = 0; i < 10; i++) s.anchor.setAttribute('style', `left: ${i}px; top: ${i}px;`);
    await collect('rescan', () => flow.controller.scan());
    const state = flow.controller.getState();
    const status = flow.api('content-entry').stateText(state, flow.result);
    const output = { name: s.nameElement.textContent, description: s.descriptionElement.textContent };
    steps.mutatePresentationApply = { ok: true, value: { applyCalls, writes } };
    flow.controller.dispose(); h.controller.dispose();
    variants.push({ variant, steps, beforeAppearance, state, status, output, proofVerified: proof?.status === 'verified', parsed: !!parsed });
  }
  const rows = [];
  for (const row of fixture.rows) {
    const s = surface(0, row), before = s.anchor.outerHTML, h = harness(s, apiRoot);
    await h.controller.start();
    const output = { name: s.nameElement.textContent, description: s.descriptionElement.textContent };
    rows.push({ id: row.id, nameTranslated: output.name !== row.name,
      descriptionTranslated: output.description !== (() => { const t = surface(0, row); return t.descriptionElement.textContent; })(), output });
    await h.controller.setEnabled(false);
    if (s.anchor.outerHTML !== before) throw Error('restoration failed: ' + row.id);
    h.controller.dispose();
  }
  return { origin: 'origin/main 86a222b', provenance: '使用者 Chrome 實測 2026-12-04；零依賴 DOM 替身', identity: source.identity,
    reproduced: variants.some(v => v.status === '目前沒有可信的本機資料身分，保留原站內容。'),
    firstFailure: null, variants, counts: { total: rows.length, names: rows.filter(r => r.nameTranslated).length,
      descriptions: rows.filter(r => r.descriptionTranslated).length }, rows };
}
module.exports = { surface, harness, audit, root, source, fixture };
