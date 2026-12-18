const test = require('node:test');
const assert = require('node:assert/strict');
const fixture = require('../fixtures/syp829-skills-1.13.4-subset.json');
const { createReleaseDatasetResolver } = require('../../extension/shared/production-dataset.js');

// Live English text that GamesLantern renders for the two SYP-829 samples (template + 1.13.4 values).
const LIVE = Object.freeze({
  'Enhanced Desperado': 'Swaps to and reloads your Ranged Weapon, entering Enhanced Desperado for 10s. For the duration, you count as Dodging against Ranged Attacks, Sprinting costs no Stamina, and you gain 20% Sprint Speed.\n\nWhile the ability is active, reloading your weapon does not reduce your Ammo Reserve.\n\nAdditionally, Enemies within Close Range become highlighted. Killing highlighted enemies with your Ranged Weapon extends the duration by 1s. After 20s, the extending becomes diminished.\n\nBase Cooldown: 45s.\n\nThis is an augmented version of Desperado.',
  'Gunslinger Improved': 'When an Ammo pickup is collected by you or allies in Coherency, you each replenish Ammo equal to 10% of that pickup.\n\nThis is an augmented version of Gunslinger.',
  'Up Close': 'Replenish 5% Toughness on Close Kill.'
});

function setup({ nameReferences = fixture.nameReferences } = {}) {
  const skills = structuredClone(fixture.skills);
  const identity = { schemaVersion: skills.schemaVersion, gameVersion: skills.gameVersion, sourceCommit: skills.sourceCommit, textBatch: skills.textBatch };
  const docs = {}, calls = [];
  const index = {
    gameVersion: skills.gameVersion, category: 'skills-index', schemaVersion: skills.schemaVersion,
    items: skills.items.map((item, n) => {
      docs[`domains/skills/${n}.json`] = { ...skills, category: 'skills', items: [item] };
      return { id: item.id, name: item.name, sourceNameKey: item.source.text.keys.name, path: `domains/skills/${n}.json` };
    }),
    ...(nameReferences ? { nameReferences: structuredClone(nameReferences) } : {})
  };
  const client = {
    initialize: async () => ({ status: 'ready', identity, index, terms: { items: [] } }),
    getFile: async path => { calls.push(path); if (!docs[path]) throw new Error('missing'); return docs[path]; }
  };
  return { client, calls, index, docs };
}

function card(name, description = LIVE[name]) {
  return { structure: 'gameslantern-ability-card-v1', name, description };
}

// Scenario: production 1.13.4 publishes nameReferences for talents that are not in the skill tree.
// Purpose: Enhanced Desperado and Gunslinger Improved resolve their referenced base talent and translate.
test('SYP829_T10_正式資料名稱參照讓兩筆技能說明可解析', async () => {
  const f = setup();
  const resolver = createReleaseDatasetResolver({ client: f.client });
  await resolver.initialize('skills');

  const desperado = await resolver.findSkill(card('Enhanced Desperado'));
  const gunslinger = await resolver.findSkill(card('Gunslinger Improved'));

  assert.equal(desperado?.descriptionResolution?.status, 'resolved');
  assert.match(desperado.translatedDescription, /進入強化亡命之徒狀態/);
  assert.match(desperado.translatedDescription, /該天賦是亡命之徒的強化版。$/);
  assert.equal(gunslinger?.descriptionResolution?.status, 'resolved');
  assert.match(gunslinger.translatedDescription, /此為神射手的強化版本。$/);
});

// Scenario: the veteran talent "Desperado" shares the English name of the broker base ability.
// Purpose: the exact localization key decides the Chinese name; the English collision must not block or swap it.
test('SYP829_T20_英文同名的老兵天賦不得取代或阻擋鍵值參照', async () => {
  const f = setup();
  assert.ok(f.index.items.some(row => row.name.en === 'Desperado' && row.sourceNameKey !== 'loc_talent_broker_ability_focus'));
  const resolver = createReleaseDatasetResolver({ client: f.client });
  await resolver.initialize('skills');
  const model = await resolver.findSkill(card('Enhanced Desperado'));
  assert.match(model?.translatedDescription ?? '', /亡命之徒的強化版/);
});

// Scenario: an older dataset without nameReferences, or one whose reference is unsafe.
// Purpose: fail closed and keep the original text instead of guessing.
test('SYP829_T30_缺少或不安全的名稱參照保留原文', async () => {
  for (const nameReferences of [null,
    { ...fixture.nameReferences, loc_talent_broker_aura_gunslinger: { en: 'Gunslinger', zh: '{bad}' } },
    { ...fixture.nameReferences, loc_talent_broker_aura_gunslinger: { en: 'Gunslinger' } }]) {
    const f = setup({ nameReferences });
    const resolver = createReleaseDatasetResolver({ client: f.client });
    await resolver.initialize('skills');
    assert.equal(await resolver.findSkill(card('Gunslinger Improved')), null, JSON.stringify(nameReferences));
  }
});

// Scenario: the page text differs from the resolved English (different referenced name or value).
// Purpose: keep the unique exact-match rule; a reference only fills a placeholder, never loosens matching.
test('SYP829_T40_名稱參照不放寬唯一精確匹配', async () => {
  const f = setup();
  const resolver = createReleaseDatasetResolver({ client: f.client });
  await resolver.initialize('skills');
  for (const description of [
    LIVE['Gunslinger Improved'].replace('of Gunslinger.', 'of Desperado.'),
    LIVE['Gunslinger Improved'].replace('10%', '15%'),
    LIVE['Enhanced Desperado'].replace('version of Desperado.', 'version of Enhanced Desperado.')
  ]) {
    const name = description.includes('Ammo pickup') ? 'Gunslinger Improved' : 'Enhanced Desperado';
    assert.equal(await resolver.findSkill(card(name, description)), null, description.slice(-40));
  }
  // An item without name parameters is unaffected.
  assert.equal((await resolver.findSkill(card('Up Close')))?.translatedDescription, '近距離擊殺敵人後，恢復5%韌性。');
});

// Scenario: the referenced key is also present in the verified skill index.
// Purpose: the published skill row stays authoritative; nameReferences only fill keys that are missing.
test('SYP829_T50_索引已有的鍵不被名稱參照覆寫', async () => {
  const f = setup({ nameReferences: { ...fixture.nameReferences,
    loc_talent_broker_ability_focus_improved: { en: 'Enhanced Desperado', zh: '錯誤名稱' } } });
  const resolver = createReleaseDatasetResolver({ client: f.client });
  await resolver.initialize('skills');
  const model = await resolver.findSkill(card('Enhanced Desperado'));
  assert.match(model?.translatedDescription ?? '', /進入強化亡命之徒狀態/);
  assert.doesNotMatch(model?.translatedDescription ?? '', /錯誤名稱/);
});
