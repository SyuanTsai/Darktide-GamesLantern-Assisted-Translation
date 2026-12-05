const test = require('node:test');
const assert = require('node:assert/strict');
const { displayFixture } = require('../helpers/source-data-display.cjs');
const { createReleaseDatasetResolver } = require('../../extension/shared/production-dataset.js');
function setup() {
  const data = displayFixture(), calls = [], init = [];
  const docs = {}, indexes = {};
  for (const kind of ['skills','blessings','weapons']) {
    indexes[kind] = { items: data[kind].items.map((item, n) => ({id:item.id, name:item.name, sourceNameKey:item.source?.text?.keys?.name, family:item.values.family, mark:item.values.mark, path:`domains/${kind}/${n}.json`})) };
    data[kind].items.forEach((item,n) => { docs[`domains/${kind}/${n}.json`] = {...data[kind],items:[item]}; });
  }
  const client = { initialize: async domain => { init.push(domain); return {status:'ready',identity:data.current,index:indexes[domain],terms:data.terms}; }, getFile: async path => {calls.push(path); if (!docs[path]) throw Error('missing'); return docs[path];} };
  return {data,indexes,docs,client,calls,init};
}
// Scenario: one name points to one detail. Purpose: resolve only that detail and preserve the existing exact matcher.
test('UnitT10_技能只讀候選明細並精確比對', async () => {
  const f=setup(), r=createReleaseDatasetResolver({client:f.client});
  await r.initialize('skills');
  const model=await r.findSkill({structure:'gameslantern-ability-card-v1',name:'Example',description:'Complete English description.\n\nSecond paragraph.'});
  assert.equal(model.id,f.data.skills.items[0].id); assert.deepEqual(f.calls,['domains/skills/0.json']);
});
// Scenario: same-name candidate is missing. Purpose: do not infer uniqueness from a partial response.
test('UnitT20_同名候選讀取失敗時不翻譯', async () => {
  const f=setup(); f.indexes.skills.items[1].name=f.indexes.skills.items[0].name; delete f.docs['domains/skills/1.json'];
  const r=createReleaseDatasetResolver({client:f.client}); await r.initialize('skills');
  assert.equal(await r.findSkill({structure:'gameslantern-ability-card-v1',name:'Example',description:'Complete English description.\n\nSecond paragraph.'}),null);
  assert.deepEqual(f.calls,['domains/skills/0.json','domains/skills/1.json']);
});
// Given: two uniquely resolvable skills. When: only Other gains an exact duplicate.
// Then: Other is rejected without affecting Example's complete result.
test('UnitT25_同名同描述歧義只影響該項', async () => {
  const example = {structure:'gameslantern-ability-card-v1',name:'Example',description:'Complete English description.\n\nSecond paragraph.'};
  const other = {structure:'gameslantern-ability-card-v1',name:'Other',description:'Other English description.'};
  async function resolve(duplicate) {
    const f = setup(), item = f.docs['domains/skills/1.json'].items[0];
    item.name = {...item.name, zh:'其他'};
    item.official = {en:other.description, zh:'其他說明。'};
    f.indexes.skills.items[1].name = item.name;
    if (duplicate) {
      f.indexes.skills.items.push({...f.indexes.skills.items[1], id:'duplicate-other', path:'domains/skills/duplicate.json'});
      f.docs['domains/skills/duplicate.json'] = {...f.docs['domains/skills/1.json'], items:[{...structuredClone(item), id:'duplicate-other'}]};
    }
    const r = createReleaseDatasetResolver({client:f.client}); await r.initialize('skills');
    return {example:await r.findSkill(example), other:await r.findSkill(other)};
  }
  const before = await resolve(false), after = await resolve(true);
  assert.ok(before.example); assert.ok(before.other);
  assert.equal(after.other, null);
  assert.deepEqual(after.example, before.example);
});
// Scenario: more than five name candidates. Purpose: fail closed without downloading any detail.
test('UnitT30_技能候選超過上限不讀明細', async () => {
  const f=setup(); f.indexes.skills.items=Array.from({length:6},(_,i)=>({...f.indexes.skills.items[0],id:String(i),path:`domains/skills/${i}.json`}));
  const r=createReleaseDatasetResolver({client:f.client}); await r.initialize('skills');
  assert.equal(await r.findSkill({structure:'gameslantern-ability-card-v1',name:'Example',description:'x'}),null); assert.deepEqual(f.calls,[]);
});
// Scenario: blessing options are built from the verified index. Purpose: reading the menu never downloads the complete blessing set.
test('UnitT40_祝福選單不讀明細且單選只讀該筆', async () => {
  const f=setup(),r=createReleaseDatasetResolver({client:f.client}); await r.initialize('blessings');
  assert.equal(r.getBlessingOptions().length,1); assert.deepEqual(f.calls,[]);
  assert.equal((await r.getBlessingModels('domains/blessings/0.json')).length,4);
  assert.deepEqual(f.calls,['domains/blessings/0.json']);
});
// Scenario: a skill references a source localization key present in the verified index. Purpose: resolve it without downloading the referenced skill, and reject duplicate keys or English names.
test('UnitT50_跨項名稱使用索引並拒絕重複鍵與英文', async () => {
  for (const duplicate of ['none','key','english']) {
    const f=setup(), skill=f.docs['domains/skills/0.json'].items[0], ref=f.indexes.skills.items[1];
    ref.sourceNameKey='loc_test_reference'; ref.name={en:'Reference',zh:'引用',origin:'official'};
    skill.official={en:'Gain {talent_name:%s}.',zh:'獲得{talent_name:%s}。'};
    skill.values.params={talent_name:{value:'loc_test_reference'}};
    if (duplicate !== 'none') f.indexes.skills.items.push({...ref,id:'duplicate',path:'domains/skills/extra.json',sourceNameKey:duplicate==='key'?ref.sourceNameKey:'loc_other',name:duplicate==='key'?{...ref.name,en:'Another'}:ref.name});
    const r=createReleaseDatasetResolver({client:f.client}); await r.initialize('skills');
    const model=await r.findSkill({structure:'gameslantern-ability-card-v1',name:'Example',description:'Gain Reference.'});
    if (duplicate==='none') assert.equal(model?.translatedDescription,'獲得引用。'); else assert.equal(model,null);
    assert.deepEqual(f.calls,['domains/skills/0.json']);
  }
});
// Scenario: a detail changes the indexed source key. Purpose: reject inconsistent locator data before projection.
test('UnitT60_來源鍵與明細不一致不翻譯', async () => {
  const f=setup(); f.indexes.skills.items[0].sourceNameKey='loc_wrong';
  const r=createReleaseDatasetResolver({client:f.client}); await r.initialize('skills');
  assert.equal(await r.findSkill({structure:'gameslantern-ability-card-v1',name:'Example',description:'Complete English description.\n\nSecond paragraph.'}),null);
});
// Scenario: a weapon detail references a blessing already represented by its index. Purpose: project the weapon without reading blessing details.
test('UnitT70_武器只讀候選系列並使用祝福索引', async () => {
  const f=setup(),r=createReleaseDatasetResolver({client:f.client}); await r.initialize('weapons');
  const result=await r.findWeapon({structure:'gameslantern-weapon-detail-v1',href:'https://darktide.gameslantern.com/weapons/example-sword/mk-i-example-sword',title:'Mk I Example Sword',mirrorTitle:'Mk I Example Sword',imageAlt:'Header Image',imageSrc:'https://darktide.gameslantern.com/storage/sites/darktide/weapons/x.png'});
  assert.equal(result?.mark.id,f.data.weapons.items[0].id); assert.deepEqual(f.calls,['domains/weapons/0.json','domains/weapons/1.json']);
  assert.equal(result.mark.blessings[0].name,'範例祝福');
});
// Scenario: all captured ability observations use a fixture-derived sharded release. Purpose: preserve existing exact-match results and bound each candidate lookup.
test('InterT80_真實618筆定位與既有模型一致', async () => {
  const {fixture,source,surface}=require('../helpers/live-coverage.cjs');
  const p=require('../../extension/shared/presentation.js');
  const items=source.documents.skills.items, rows=items.map((item,n)=>({id:item.id,name:item.name,sourceNameKey:item.source?.text?.keys?.name,path:`domains/skills/${n}.json`}));
  let calls=[]; const client={initialize:async()=>({status:'ready',identity:source.identity,index:{items:rows},terms:source.documents.terms}),getFile:async path=>{calls.push(path);const n=Number(path.match(/(\d+)\.json$/)[1]);return {category:'skills',items:[items[n]]};}};
  const r=createReleaseDatasetResolver({client}); await r.initialize('skills'); const models=p.buildSkillViewModels(source); let matched=0;
  for (const row of fixture.rows) {
    const s=surface(row), observation={structure:'gameslantern-ability-card-v1',name:row.name,description:s.descriptionElement.textContent}; calls=[];
    const old=p.findMatchingModels(models,observation,p.matchesSkillObservation), found=await r.findSkill(observation);
    assert.equal(found?.id ?? null,old.length===1?old[0].id:null,row.name);
    assert.ok(new Set(calls).size<=5,row.name); if(found) matched++;
  }
  assert.ok(matched>0);
});
// Scenario: a series file omits another mark advertised under the same path. Purpose: do not treat incomplete candidate data as proof of uniqueness.
test('UnitT90_武器系列缺少索引標記則拒絕', async () => {
  const f=setup(); f.indexes.weapons.items[1].path='domains/weapons/0.json';
  const r=createReleaseDatasetResolver({client:f.client}); await r.initialize('weapons');
  const result=await r.findWeapon({structure:'gameslantern-weapon-detail-v1',href:'https://darktide.gameslantern.com/weapons/example-sword/mk-i-example-sword',title:'Mk I Example Sword',mirrorTitle:'Mk I Example Sword',imageAlt:'Header Image',imageSrc:'https://darktide.gameslantern.com/storage/sites/darktide/weapons/x.png'});
  assert.equal(result,null);
});
// Scenario: 21 blessings share a name and the user selects one. Purpose: keep the menu index-only and fetch just the chosen detail, counting the weapon index independently.
test('UnitT95_二十一同名祝福僅讀所選明細', async () => {
  const f=setup(), original=f.indexes.blessings.items[0];
  f.indexes.blessings.items=Array.from({length:21},(_,i)=>({...original,id:i===0?original.id:`other-${i}`,path:`domains/blessings/${i}.json`}));
  const r=createReleaseDatasetResolver({client:f.client}); await r.initialize('blessings');
  assert.equal(r.getBlessingOptions().length,21); assert.deepEqual(f.calls,[]); assert.deepEqual(f.init,['blessings']);
  assert.equal((await r.getBlessingModels('domains/blessings/0.json')).length,4);
  assert.deepEqual(f.calls,['domains/blessings/0.json']); assert.deepEqual(f.init,['blessings','weapons']);
});
// Scenario: three weapon series paths are possible candidates for the same title. Purpose: reject the lookup before making any detail or dependency request.
test('UnitT96_武器候選超過兩路徑不讀明細', async () => {
  const f=setup(), original=f.indexes.weapons.items[0];
  f.indexes.weapons.items=Array.from({length:3},(_,i)=>({...original,id:`weapon-${i}`,path:`domains/weapons/${i}.json`}));
  const r=createReleaseDatasetResolver({client:f.client}); await r.initialize('weapons');
  const result=await r.findWeapon({structure:'gameslantern-weapon-detail-v1',href:'https://darktide.gameslantern.com/weapons/example-sword/mk-i-example-sword',title:'Mk I Example Sword',mirrorTitle:'Mk I Example Sword',imageAlt:'Header Image',imageSrc:'https://darktide.gameslantern.com/storage/sites/darktide/weapons/x.png'});
  assert.equal(result,null); assert.deepEqual(f.calls,[]); assert.deepEqual(f.init,['weapons']);
});
