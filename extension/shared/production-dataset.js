(function (root, factory) {
  const commonJs = typeof module === 'object' && module.exports;
  const api = factory(commonJs ? require('./presentation.js') : root.W11Presentation);
  if (commonJs) module.exports = api;
  root.W16ProductionDataset = api;
})(typeof globalThis === 'object' ? globalThis : this, function (presentationApi) {
  'use strict';

  const MAX_EVIDENCE_BYTES = 16 * 1024 * 1024;

  function exactKeys(value, expected, label) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError(label + ' must be an object');
    const actual = Object.keys(value).sort();
    const keys = [...expected].sort();
    if (actual.length !== keys.length || actual.some((key, index) => key !== keys[index])) {
      throw new TypeError(label + ' must contain exactly: ' + keys.join(', '));
    }
  }

  function toBytes(value) {
    if (value instanceof ArrayBuffer) return new Uint8Array(value);
    if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
    if (Array.isArray(value) && value.every((byte) => Number.isInteger(byte) && byte >= 0 && byte <= 255)) {
      return Uint8Array.from(value);
    }
    throw new TypeError('native DOM evidence must be bytes');
  }

  function normalizePatch(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('native patch evidence is invalid');
    if (value.status === 'selected') {
      exactKeys(value, ['status', 'label'], 'selected native patch');
      if (typeof value.label !== 'string' || !value.label.trim()) throw new TypeError('selected patch label is invalid');
      return Object.freeze({ status: 'selected', label: value.label });
    }
    exactKeys(value, ['status'], 'native patch');
    if (!['absent', 'ambiguous'].includes(value.status)) throw new TypeError('native patch status is invalid');
    return Object.freeze({ status: value.status });
  }

  function normalizeSkillObservation(value) {
    exactKeys(value, ['structure', 'name', 'description', ...(value.gameslanternId === undefined ? [] : ['gameslanternId'])], 'native skill observation');
    if (value.gameslanternId !== undefined && (typeof value.gameslanternId !== 'string' || !value.gameslanternId)) throw new TypeError('invalid observed ID');
    if (!['gameslantern-ability-card-v1', 'gameslantern-ability-detail-v1'].includes(value.structure)
      || typeof value.name !== 'string' || !value.name.trim()
      || typeof value.description !== 'string' || !value.description.trim()) {
      throw new TypeError('native skill observation is incomplete');
    }
    return Object.freeze({ structure: value.structure, name: value.name, description: value.description, ...(value.gameslanternId === undefined ? {} : {gameslanternId:value.gameslanternId}) });
  }

  function normalizeWeaponObservation(value) {
    exactKeys(value, ['structure', 'route', 'title', 'mirrorTitle', 'imageAlt', 'imagePath', ...(value.gameslanternId === undefined ? [] : ['gameslanternId'])], 'native weapon observation');
    if (value.gameslanternId !== undefined && (typeof value.gameslanternId !== 'string' || !value.gameslanternId)) throw new TypeError('invalid observed ID');
    if (value.structure !== 'gameslantern-weapon-detail-v1'
      || typeof value.route !== 'string' || typeof value.title !== 'string'
      || typeof value.mirrorTitle !== 'string' || value.imageAlt !== 'Header Image'
      || typeof value.imagePath !== 'string') throw new TypeError('native weapon observation is incomplete');
    if (!/^\/weapons\/[a-z0-9-]+\/[a-z0-9-]+\/?$/i.test(value.route)
      || !value.imagePath.startsWith('/storage/sites/darktide/weapons/')
      || !/\.(?:png|webp|jpe?g)$/i.test(value.imagePath)) {
      throw new TypeError('native weapon observation escaped its supported page or image path');
    }
    return Object.freeze({ structure: value.structure,
      href: 'https://darktide.gameslantern.com' + value.route,
      title: value.title, mirrorTitle: value.mirrorTitle, imageAlt: value.imageAlt,
      ...(value.gameslanternId === undefined ? {} : {gameslanternId:value.gameslanternId}),
      imageSrc: 'https://darktide.gameslantern.com' + value.imagePath });
  }

  function parseNativeEvidence(rawValue) {
    const bytes = toBytes(rawValue);
    if (bytes.byteLength === 0 || bytes.byteLength > MAX_EVIDENCE_BYTES) throw new TypeError('native DOM evidence size is invalid');
    let value;
    try { value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
    catch (_) { throw new TypeError('native DOM evidence is not valid UTF-8 JSON'); }
    exactKeys(value, ['schemaVersion', 'pathname', 'patch', 'skills', 'weapons'], 'native DOM evidence');
    if (value.schemaVersion !== 'w11-native-dom-evidence/1'
      || typeof value.pathname !== 'string'
      || !/^\/(?:build-editor|abilities(?:\/[a-z0-9-]+)?|weapon-blessing-traits|weapons(?:\/[a-z0-9-]+){1,2})\/?$/i.test(value.pathname)
      || !Array.isArray(value.skills) || !Array.isArray(value.weapons)) {
      throw new TypeError('native DOM evidence is invalid');
    }
    if (value.weapons.some((weapon) => weapon.route !== value.pathname)
      || (value.skills.some((skill) => skill.structure === 'gameslantern-ability-detail-v1')
        && !/^\/abilities\/[a-z0-9-]+\/?$/i.test(value.pathname))) {
      throw new TypeError('native DOM evidence does not match its observed page route');
    }
    return Object.freeze({ pathname: value.pathname, patch: normalizePatch(value.patch),
      skills: Object.freeze(value.skills.map(normalizeSkillObservation)),
      weapons: Object.freeze(value.weapons.map(normalizeWeaponObservation)) });
  }

  function createProductionDatasetResolver({ loadSnapshot, presentationApi: presentation = presentationApi } = {}) {
    if (typeof loadSnapshot !== 'function') throw new TypeError('production dataset resolver requires a verified snapshot loader');
    if (!presentation || typeof presentation.buildSkillViewModels !== 'function'
      || typeof presentation.buildWeaponFamilyViewModels !== 'function'
      || typeof presentation.matchesSkillObservation !== 'function'
      || typeof presentation.matchesWeaponObservation !== 'function') {
      throw new TypeError('production dataset presentation functions are unavailable');
    }
    let snapshotPromise = null;
    let loadedSnapshot = null;
    let lastLoadFailed = false;
    const viewModels = new WeakMap();

    function getViewModels(snapshot) {
      if (!viewModels.has(snapshot)) {
        let skills = [], weaponFamilies = [];
        try { skills = presentation.buildSkillViewModels(snapshot); } catch (_) { /* no applicable skills */ }
        try { weaponFamilies = presentation.buildWeaponFamilyViewModels(snapshot); } catch (_) { /* no applicable weapons */ }
        viewModels.set(snapshot, Object.freeze({ skills: Array.isArray(skills) ? skills : [],
          weaponFamilies: Array.isArray(weaponFamilies) ? weaponFamilies : [] }));
      }
      return viewModels.get(snapshot);
    }

    async function getPinnedSnapshot() {
      if (!snapshotPromise) {
        lastLoadFailed = false;
        snapshotPromise = Promise.resolve().then(() => loadSnapshot()).then((result) =>
          loadedSnapshot = result?.status === 'ready' && result.snapshot?.identity && result.snapshot.documents
            && ['schemaVersion','gameVersion','sourceCommit','textBatch'].every(k=>result.identity?.[k]===result.snapshot.identity[k]) ? result.snapshot : null, () => null)
          .then((snapshot) => { lastLoadFailed = !snapshot; return snapshot; });
      }
      return snapshotPromise;
    }

    async function resolve(rawEvidence) {
      let evidence;
      try { evidence = parseNativeEvidence(rawEvidence); }
      catch (_) { return Object.freeze({ status: 'unknown', reason: 'no-matching-presentation' }); }
      if (evidence.patch.status === 'ambiguous' || (evidence.skills.length === 0 && evidence.weapons.length === 0)) {
        return Object.freeze({ status: 'unknown', reason: 'no-matching-presentation' });
      }
      const snapshot = await getPinnedSnapshot();
      if (!snapshot) return Object.freeze({ status: 'unknown', reason: 'no-matching-presentation' });

      const { skills: skillModels, weaponFamilies: families } = getViewModels(snapshot);
      const weaponModels = Array.isArray(families)
        ? families.flatMap((family) => Array.isArray(family.marks)
          ? family.marks.map((mark) => ({ family, mark })) : []) : [];
      const hasExactSkill = evidence.skills.some((observation) => presentation.findMatchingModels(skillModels,
        observation, presentation.matchesSkillObservation).length === 1);
      const hasExactWeapon = evidence.weapons.some((observation) => presentation.findMatchingModels(
        weaponModels.map(row => row.mark), observation, presentation.matchesWeaponObservation).length === 1);
      if (!hasExactSkill && !hasExactWeapon) {
        return Object.freeze({ status: 'unknown', reason: 'no-matching-presentation' });
      }
      return Object.freeze({ status: 'verified', identity: Object.freeze({ ...snapshot.identity }),
        ...(evidence.patch.status === 'selected' ? { patchLabel: evidence.patch.label } : {}) });
    }

    function retryFailedSnapshot() {
      if (lastLoadFailed) snapshotPromise = null;
    }

    return Object.freeze({ resolve, loadPinnedSnapshotForReading: getPinnedSnapshot, getViewModels, retryFailedSnapshot });
  }

  function createReleaseDatasetResolver({ client, presentationApi: presentation = presentationApi } = {}) {
    if (!client || typeof client.initialize !== 'function' || typeof client.getFile !== 'function') throw new TypeError('release client is required');
    const states = new Map();
    async function initialize(domain, options) {
      const result = await client.initialize(domain, options);
      if (result?.status === 'ready' && Array.isArray(result.index?.items) && Array.isArray(result.terms?.items)) states.set(domain, result);
      return result;
    }
    async function state(domain) {
      if (!states.has(domain)) await initialize(domain);
      return states.get(domain);
    }
    function snapshot(base, skills = [], weapons = [], blessings = []) {
      return { identity: base.identity, documents: { skills: {items:skills}, weapons: {items:weapons}, blessings: {items:blessings}, terms:base.terms } };
    }
    function sameName(a, b) { return presentation.visibleText(a) === presentation.visibleText(b); }
    async function getDetail(row, category) {
      const doc = await client.getFile(row.path);
      if (doc?.category !== category || !Array.isArray(doc.items)) throw new TypeError('invalid detail category');
      const item = doc.items.find(value => value.id === row.id);
      if (!item || !sameName(item.name?.en, row.name?.en) || item.name?.zh !== row.name?.zh
        || (category === 'skills' && (item.source?.text?.keys?.name ?? null) !== (row.sourceNameKey ?? null))
        || (category === 'weapons' && (item.values?.family !== row.family || item.values?.mark !== row.mark))) throw new TypeError('index and detail disagree');
      return doc;
    }
    async function findSkill(observation) {
      const base = await state('skills');
      if (!base) return null;
      const rows = base.index.items.filter(row => sameName(row.name?.en, observation?.name));
      if (!rows.length || rows.length > 5) return null;
      try {
        const details = await Promise.all(rows.map(row => getDetail(row, 'skills')));
        const names = base.index.items.map(row => ({name:row.name, sourceNameKey:row.sourceNameKey}));
        const models = details.flatMap((doc, i) => presentation.buildSkillViewModels({ ...snapshot(base,
          [doc.items.find(item => item.id === rows[i].id)]), skillNames:names }));
        const matches = presentation.findMatchingModels(models, observation, presentation.matchesSkillObservation);
        return matches.length === 1 ? matches[0] : null;
      } catch (_) { return null; }
    }
    async function findWeapon(observation) {
      const base = await state('weapons');
      if (!base) return null;
      const title = presentation.visibleText(observation?.title);
      const rows = base.index.items.filter(row => title.includes(presentation.visibleText(row.name?.en)) && presentation.visibleText(row.name?.en));
      const paths = [...new Set(rows.map(row => row.path))];
      if (!paths.length || paths.length > 2) return null;
      try {
        const docs = await Promise.all(paths.map(path => getDetail(rows.find(row => row.path === path), 'weapons')));
        for (let i = 0; i < paths.length; i += 1) {
          const expected = base.index.items.filter(row => row.path === paths[i]);
          if (docs[i].items.length !== expected.length || expected.some(row => !docs[i].items.some(item => item.id === row.id))) return null;
        }
        const weapons = docs.flatMap(doc => doc.items);
        for (const item of weapons) {
          const row = base.index.items.find(entry => entry.id === item.id && paths.includes(entry.path));
          if (!row || !sameName(item.name?.en,row.name?.en) || item.values?.family !== row.family || item.values?.mark !== row.mark) return null;
        }
        const blessings = await state('blessings');
        if (!blessings) return null;
        const knownBlessings = blessings.index.items.map(row => ({id:row.id,name:row.name,key:row.id}));
        const families = presentation.buildWeaponFamilyViewModels(snapshot(base, [], weapons, knownBlessings));
        const pairs = families.flatMap(family => family.marks.map(mark => ({family,mark})));
        const matches = presentation.findMatchingModels(pairs.map(pair => pair.mark), observation, presentation.matchesWeaponObservation);
        return matches.length === 1 ? pairs.find(pair => pair.mark === matches[0]) : null;
      } catch (_) { return null; }
    }
    function getBlessingOptions() { return states.get('blessings')?.index.items ?? []; }
    async function getBlessingModels(path) {
      const base = await state('blessings');
      const row = base?.index.items.find(item => item.path === path);
      if (!row) return [];
      try {
        const doc = await getDetail(row, 'blessings');
        const weapons = await state('weapons');
        if (!weapons) return [];
        const knownWeapons = weapons.index.items.map(item => ({id:item.id,name:item.name,key:item.id,values:{family:item.family,mark:item.mark}}));
        return presentation.buildBlessingViewModels(snapshot(base, [], knownWeapons, doc.items.filter(item => item.id === row.id)));
      } catch (_) { return []; }
    }
    return Object.freeze({ initialize, findSkill, findWeapon, getBlessingOptions, getBlessingModels });
  }

  return Object.freeze({ createProductionDatasetResolver, createReleaseDatasetResolver, parseNativeEvidence });
});
