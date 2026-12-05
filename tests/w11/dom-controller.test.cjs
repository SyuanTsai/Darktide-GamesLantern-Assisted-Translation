const test = require('node:test'); const assert = require('node:assert/strict');
const { snapshot } = require('../helpers/source-data-display.cjs');
const p = require('../../extension/shared/presentation.js');
const { createDomController } = require('../../extension/shared/dom-controller.js');
function harness() {
  const s = snapshot(), model = p.buildSkillViewModels(s)[0];
  let identity = s.identity, patch = { status: 'selected', label: 'Patch A' }, restored = 0, applied = 0;
  let observation = { structure: 'gameslantern-ability-card-v1', name: model.nativeName, description: model.nativeDescription };
  const anchor = {}, slot = { anchor, identityKey: 'original' };
  const adapter = { selectedPatchLabel: () => patch, collectSkillSlots: () => [slot], collectWeaponSlots: () => [], observe: () => observation,
    applySkill: () => { applied++; return { changes: [], identityKey: slot.identityKey }; }, restore: () => { restored++; } };
  const document = { querySelectorAll: () => [] };
  const controller = createDomController({ document, adapter, getNativeSnapshotBytes: () => new Uint8Array([1]),
    identityResolver: { resolve: async () => ({ status: 'verified', identity, patchLabel: 'Patch A' }) },
    client: { initialize: async () => ({ status: 'ready', snapshot: s, identity: s.identity }) } });
  return { controller, slot, get restored() { return restored; }, get applied() { return applied; },
    setIdentity: value => { identity = value; }, setPatch: value => { patch = value; }, setObservation: value => { observation = value; }, identity: s.identity };
}
// Scenario: patch selection changes after a matching document was translated. Purpose: restore all writes and keep the document stopped.
test('UnitT10_patch切換與模糊狀態還原原文', async () => {
  for (const patch of [{ status: 'selected', label: 'Patch B' }, { status: 'ambiguous' }]) {
    const h = harness(); await h.controller.start(); assert.equal(h.controller.getState().status, 'ready');
    h.setPatch(patch); await h.controller.scan(); assert.equal(h.controller.getState().status, 'original'); assert.equal(h.restored, 1);
    h.setPatch({ status: 'selected', label: 'Patch A' }); await h.controller.scan(); assert.equal(h.applied, 1); h.controller.dispose();
  }
});
// Scenario: any of four snapshot identity fields changes with the same English text. Purpose: same-text cross-version reuse is rejected.
test('UnitT20_快照四欄任一變更皆還原且停止', async () => {
  for (const key of ['schemaVersion', 'gameVersion', 'sourceCommit', 'textBatch']) {
    const h = harness(); await h.controller.start(); h.setIdentity({ ...h.identity, [key]: 'changed' }); await h.controller.scan();
    assert.equal(h.controller.getState().reason, 'identity-changed'); assert.equal(h.restored, 1); h.controller.dispose();
  }
});
// Scenario: unmatched content or a reused slot is seen, then the user disables translation. Purpose: no guessing and reversible document writes.
test('UnitT30_不匹配保留原文且停用會還原', async () => {
  const h = harness(); h.setObservation({ structure: 'gameslantern-ability-card-v1', name: 'other', description: 'other' });
  await h.controller.start(); assert.equal(h.applied, 0); assert.equal(h.controller.getState().status, 'original'); h.controller.dispose();
  const enabled = harness(); await enabled.controller.start(); await enabled.controller.setEnabled(false); assert.equal(enabled.restored, 1);
  await enabled.controller.setEnabled(true); assert.equal(enabled.applied, 2); enabled.slot.identityKey = 'reused'; await enabled.controller.scan();
  assert.equal(enabled.restored, 2); assert.equal(enabled.applied, 2); enabled.controller.dispose();
});

// Scenario: an actual adapter and controller rescan marked detail text and then see an unexpected site element. Purpose: retain owned marks while rejecting changed source structure.
test('InterT05_實際控制器重掃勘誤與結構變更', async () => {
 const {displayFixture}=require('../helpers/source-data-display.cjs');
 const {createDocument,descendants}=require('../helpers/display-dom.cjs');
 const {createDomAdapter}=require('../../extension/shared/dom-adapter.js');
 for(const field of ['name','official']) {
  const data=displayFixture(), text=field==='name'?'範例':'中文';
  data.skills.items[0].errata=[{locale:'zh',official:text,corrected:'修正',valueRefs:['/values/params/bonus'], sources: [{ path: 'source.lua', line: 1 }],anchor:{field,locale:'zh',text,occurrence:1}}];
  const s=snapshot(data), document=createDocument(); document.nodeType=9; document.location={href:'https://darktide.gameslantern.com/abilities/example',pathname:'/abilities/example'};
  document.defaultView.addEventListener=()=>{}; document.defaultView.removeEventListener=()=>{};
  const container=document.createElement('div'), name=document.createElement('div'), description=document.createElement('div');
  container.matches=selector=>selector==='div.shadow-md.border.max-w-sm'; name.textContent='Example';
  for(const [i,part] of data.skills.items[0].official.en.split('\n\n').entries()){if(i)description.append(document.createElement('br'),document.createElement('br'));description.append(document.createTextNode(part));}
  container.append(name,description); Object.defineProperty(name,'nextElementSibling',{get:()=>description});
  container.querySelectorAll=selector=>selector==='div.text-lg'?[name]:selector==='div.font-normal.leading-5'?[description]:[];
  description.querySelectorAll=selector=>selector==='br'?descendants(description,n=>n.tagName==='BR'):selector==='*'?descendants(description,n=>n.nodeType===1):[];
  document.querySelectorAll=selector=>selector==='div.shadow-md.border.max-w-sm'?[container]:[];
  const actual=createDomAdapter({document}), adapter={...actual,collectWeaponSlots:()=>[],selectedPatchLabel:()=>({status:'absent'})};
  const controller=createDomController({document,adapter,getNativeSnapshotBytes:()=>new Uint8Array([1]),identityResolver:{resolve:async()=>({status:'verified',identity:s.identity})},client:{initialize:async()=>({status:'ready',snapshot:s,identity:s.identity})}});
  await controller.start(); for(let i=0;i<4;i++){await controller.scan();assert.equal(controller.getState().status,'ready');assert.equal(descendants(container,n=>n.tagName==='MARK').length,1);}
  name.append(document.createElement('em')); await controller.scan(); assert.equal(controller.getState().status,'original'); assert.equal(descendants(container,n=>n.tagName==='MARK').length,0);
  await controller.setEnabled(false); assert.equal(descendants(container,n=>n.tagName==='MARK').length,0); controller.dispose();
 }
});

{
const test = require('node:test');
const assert = require('node:assert/strict');
const { snapshot } = require('../helpers/source-data-display.cjs');
const presentation = require('../../extension/shared/presentation.js');
const { createDomController } = require('../../extension/shared/dom-controller.js');
function deferred() { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; }
function releaseHarness(findSkill) {
  const data = snapshot(), model = presentation.buildSkillViewModels(data)[0];
  const anchor = { isConnected: true }, slot = { anchor, identityKey: 'one', nameElement: { contains: () => true }, descriptionElement: { contains: () => true } };
  let observation = { structure: 'gameslantern-ability-card-v1', name: model.nativeName, description: model.nativeDescription };
  let applied = 0, restored = 0, patch = { status: 'absent' }, readyIdentity = data.identity;
  const document = { location: { pathname: '/abilities' }, querySelectorAll: () => [] };
  const adapter = { selectedPatchLabel: () => patch, collectSkillSlots: () => [slot], collectWeaponSlots: () => [], observe: () => observation,
    applySkill: () => { applied++; return { anchor, identityKey: slot.identityKey, changes: [{node:{isConnected:true,nodeValue:'zh'},writtenValue:'zh'}] }; }, restore: () => { restored++; } };
  const releaseResolver = { initialize: async () => { if (document.location.pathname === '/weapon-blessing-traits') throw new Error('unexpected skills initialization'); return {status:'ready', identity:readyIdentity, dataRevision:'revision'}; }, findSkill: findSkill || (async () => model), findWeapon: async () => null };
  const controller = createDomController({document, adapter, releaseResolver});
  return {controller, model, slot, document, get applied() { return applied; }, get restored() { return restored; }, setObservation: v => { observation = v; }, setPatch: v => { patch = v; }, setReadyIdentity: v => { readyIdentity = v; }};
}
// Scenario: a release resolver returns a unique matching skill. Purpose: translate without loading the legacy whole snapshot.
test('UnitT10_單檔解析可獨立翻譯', async () => {
  const h = releaseHarness(); await h.controller.start(); assert.equal(h.applied, 1); assert.equal(h.controller.getState().status, 'ready'); h.controller.dispose();
});
// Scenario: a tooltip changes while its first read is pending. Purpose: stale completion never writes into a reused anchor.
test('UnitT20_延遲完成不覆寫已變更內容', async () => {
  const pending = deferred(); const h = releaseHarness(() => pending.promise); const scan = h.controller.start();
  await new Promise(resolve => setImmediate(resolve)); h.setObservation({structure:'gameslantern-ability-card-v1', name:'other', description:'other'}); pending.resolve(h.model); await scan;
  assert.equal(h.applied, 0); h.controller.dispose();
});
// Scenario: translation is disabled while a read is pending. Purpose: old generation cannot write after re-enabling.
test('UnitT30_關閉後舊讀取不得提交', async () => {
  // Given: findSkill has entered a controlled pending read for an actual candidate.
  const pending = deferred(), entered = deferred();
  const h = releaseHarness(() => { entered.resolve(); return pending.promise; });
  const scan = h.controller.start();
  try {
    await entered.promise;
    assert.equal(h.applied, 0);
    // When: the user disables translation before the successful result arrives.
    await h.controller.setEnabled(false);
    assert.equal(h.controller.getState().reason, 'disabled');
    pending.resolve(h.model); await scan;
    // Then: the old result is never applied and the page remains in original state.
    assert.equal(h.applied, 0);
    assert.equal(h.controller.getState().status, 'original');
    assert.equal(h.controller.getState().reason, 'disabled');
  } finally { pending.resolve(h.model); h.controller.dispose(); }
});

// Scenario: while translation is disabled, the user changes the route or the selected editor patch, then enables once.
// Purpose: observe the current page on the first enable while retaining the same pinned release identity.
test('UnitT35_停用期間換頁或版本後首次啟用即翻譯', async () => {
  for (const change of ['route', 'patch']) {
    const h = releaseHarness();
    if (change === 'patch') { h.document.location.pathname = '/build-editor'; h.setPatch({status:'selected',label:'Patch A'}); }
    await h.controller.start(); const identity = h.controller.getState().identity; assert.equal(h.applied,1);
    await h.controller.setEnabled(false);
    if (change === 'route') h.document.location.pathname = '/abilities/example';
    else h.setPatch({status:'selected',label:'Patch B'});
    await h.controller.setEnabled(true);
    assert.equal(h.applied,2,change); assert.equal(h.controller.getState().status,'ready',change);
    assert.equal(h.controller.getState().stopped,false,change); assert.deepEqual(h.controller.getState().identity,identity,change);
    h.controller.dispose();
  }
});

// Scenario: a different release identity is returned after a disabled page is re-enabled.
// Purpose: resetting the page guard must not reset the pinned release identity.
test('UnitT36_重新啟用仍拒絕不同資料身分', async () => {
  const h=releaseHarness(); await h.controller.start(); const identity=h.controller.getState().identity;
  await h.controller.setEnabled(false); h.document.location.pathname='/abilities/example';
  h.setReadyIdentity({...identity, sourceCommit:'different'}); await h.controller.setEnabled(true);
  assert.equal(h.applied,1); assert.equal(h.controller.getState().reason,'no-compatible-data'); assert.deepEqual(h.controller.getState().identity,identity); h.controller.dispose();
});

// Scenario: a slot object is reused with a different identity while its read is pending. Purpose: the old result cannot apply even if its text is unchanged.
test('UnitT40_重用節點鍵變更不得套用舊結果', async () => {
  const pending = deferred(); const h = releaseHarness(() => pending.promise); const scan = h.controller.start();
  await new Promise(resolve => setImmediate(resolve)); h.slot.identityKey = 'two'; pending.resolve(h.model); await scan;
  assert.equal(h.applied, 0); h.controller.dispose();
});
// Scenario: route changes while a single-file read is pending. Purpose: restore and stop instead of applying on the new route.
test('UnitT50_路由改變阻止延遲套用', async () => {
  const pending = deferred(); const h = releaseHarness(() => pending.promise); const scan = h.controller.start();
  await new Promise(resolve => setImmediate(resolve)); h.document.location.pathname = '/build-editor'; pending.resolve(h.model); await scan;
  assert.equal(h.applied, 0); assert.equal(h.controller.getState().reason, 'identity-changed'); h.controller.dispose();
});


// Scenario: a pending tooltip fails after a newer tooltip has already loaded. Purpose: the older failure does not suppress the newer translation.
test('UnitT60_舊單檔失敗不影響新提示框', async () => {
  const old = deferred(); let calls = 0; let h;
  h = releaseHarness(() => ++calls === 1 ? old.promise : Promise.resolve(h.model));
  const first = h.controller.start(); await new Promise(resolve => setImmediate(resolve));
  h.slot.identityKey = 'two'; const second = h.controller.scan(); await second;
  old.resolve(null); await first; assert.equal(h.applied, 1); assert.equal(h.controller.getState().status, 'ready'); h.controller.dispose();
});
// Scenario: the selected patch changes while a file is loading. Purpose: stop and reject the delayed result.
test('UnitT70_版本選擇變更阻止延遲套用', async () => {
  const pending = deferred(); const h = releaseHarness(() => pending.promise); const scan = h.controller.start();
  await new Promise(resolve => setImmediate(resolve)); h.setPatch({status:'selected',label:'Changed'}); pending.resolve(h.model); await scan;
  assert.equal(h.applied, 0); assert.equal(h.controller.getState().reason, 'patch-selection-changed'); h.controller.dispose();
});


// Scenario: a long abilities page has one visible and one offscreen card, then the user scrolls. Purpose: read only visible cards and continue after intersection.
test('UnitT80_優先讀可見卡並於捲動後載入', async () => {
  const data = snapshot(), model = presentation.buildSkillViewModels(data)[0]; let callback, reads = 0, scroll = false;
  const view = {innerWidth:100, innerHeight:100, addEventListener(){}, removeEventListener(){}, IntersectionObserver: class {
    constructor(cb){callback=cb;} observe(){} unobserve(){} disconnect(){}
  }};
  const anchors = [0,1].map(i => ({isConnected:true, getBoundingClientRect:() => ({top: i === 0 || scroll ? 10 : 200, bottom: i === 0 || scroll ? 30 : 220, left:10, right:30})}));
  const slots=anchors.map((anchor,i)=>({anchor,identityKey:String(i),nameElement:{contains:()=>true},descriptionElement:{contains:()=>true}}));
  const observation={structure:'gameslantern-ability-card-v1',name:model.nativeName,description:model.nativeDescription};
  const document={location:{pathname:'/abilities'},defaultView:view,querySelectorAll:()=>[]};
  const adapter={selectedPatchLabel:()=>({status:'absent'}),collectSkillSlots:()=>slots,collectWeaponSlots:()=>[],observe:()=>observation,
    applySkill:slot=>({anchor:slot.anchor,identityKey:slot.identityKey,changes:[{node:{isConnected:true,nodeValue:'zh'},writtenValue:'zh'}]}),restore(){}};
  const releaseResolver={initialize:async()=>({status:'ready',identity:data.identity}),findSkill:async()=>{reads++;return model;},findWeapon:async()=>null};
  const controller=createDomController({document,adapter,releaseResolver}); await controller.start(); assert.equal(reads,1);
  scroll=true; callback([{target:anchors[1],isIntersecting:true}]); await new Promise(resolve=>setImmediate(resolve)); assert.equal(reads,2); controller.dispose();
});


// Scenario: Given six visible cards and an offscreen card, when one of four active reads finishes,
// then its card renders without waiting for the first read and space opens for another visible card.
// Purpose: Guard the concurrency limit, viewport checks, missing files, and navigation during reads.
test('UnitT85_同屏能力卡獨立完成且最多四筆讀取', async () => {
  const data = snapshot();
  const model = presentation.buildSkillViewModels(data)[0];
  const models = Array.from({ length: 7 }, (_, index) => ({ ...model, nativeName: `Skill ${index}` }));
  const byName = new Map(models.map((entry, index) => [entry.nativeName, index]));
  const pending = models.map(() => deferred());
  const started = [];
  const applied = [];
  const restored = [];
  const offscreen = new Set([6]);
  let active = 0;
  let peak = 0;
  const view = {
    innerWidth: 100, innerHeight: 100, addEventListener() {}, removeEventListener() {},
    IntersectionObserver: class { observe() {} unobserve() {} disconnect() {} }
  };
  const slots = models.map((_, index) => ({
    anchor: {
      isConnected: true,
      getBoundingClientRect() {
        const top = offscreen.has(index) ? 200 : 10;
        return { top, bottom: top + 20, left: 10, right: 30 };
      }
    },
    identityKey: index,
    nameElement: { contains: () => true },
    descriptionElement: { contains: () => true }
  }));
  const document = { location: { pathname: '/abilities' }, defaultView: view, querySelectorAll: () => [] };
  const adapter = {
    selectedPatchLabel: () => ({ status: 'absent' }),
    collectSkillSlots: () => slots,
    collectWeaponSlots: () => [],
    observe: slot => ({
      structure: 'gameslantern-ability-card-v1', name: models[slot.identityKey].nativeName,
      description: model.nativeDescription
    }),
    applySkill(slot) {
      applied.push(slot.identityKey);
      return {
        anchor: slot.anchor, identityKey: slot.identityKey,
        changes: [{ node: { isConnected: true, nodeValue: 'zh' }, writtenValue: 'zh' }]
      };
    },
    restore(record) { restored.push(record.identityKey); }
  };
  const releaseResolver = {
    initialize: async () => ({ status: 'ready', identity: data.identity }),
    async findSkill(observation) {
      const index = byName.get(observation.name);
      started.push(index);
      active++;
      peak = Math.max(peak, active);
      try { return await pending[index].promise; }
      finally { active--; }
    },
    findWeapon: async () => null
  };
  const controller = createDomController({ document, adapter, releaseResolver });
  const scan = controller.start();
  try {
    await new Promise(resolve => setImmediate(resolve));
    pending[1].resolve(models[1]);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual({ started: [...started], applied: [...applied], peak },
      { started: [0, 1, 2, 3, 4], applied: [1], peak: 4 });

    // The queued card scrolls out of view, and an earlier card's single-file result is missing.
    offscreen.add(5);
    pending[0].resolve(null);
    pending[2].resolve(models[2]);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual({ started: [...started], applied: [...applied], peak },
      { started: [0, 1, 2, 3, 4], applied: [1, 2], peak: 4 });
    assert.equal(controller.getState().status, 'ready');

    // The previous page's remaining results must not render after navigation.
    document.location.pathname = '/build-editor';
    pending[3].resolve(models[3]);
    pending[4].resolve(models[4]);
    await scan;
    assert.deepEqual(applied, [1, 2]);
    assert.deepEqual(restored, [1, 2]);
    assert.equal(controller.getState().reason, 'identity-changed');
  } finally {
    pending.forEach((read, index) => read.resolve(models[index]));
    await scan;
    controller.dispose();
  }
});

// Scenario: Given a pending card read, when the same visible card is scanned again, then only the new scan may apply its result.
// Purpose: Verify the scan epoch guard independently of route, patch, and DOM changes.
test('UnitT86_同頁開始新掃描後不得套用舊結果', async () => {
  const previous = deferred();
  const current = deferred();
  let started = 0;
  const h = releaseHarness(() => (++started === 1 ? previous : current).promise);
  const previousScan = h.controller.start();
  await new Promise(resolve => setImmediate(resolve));
  const currentScan = h.controller.scan();
  try {
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(started, 2);
    previous.resolve(h.model);
    await previousScan;
    assert.equal(h.applied, 0);

    current.resolve(h.model);
    await currentScan;
    assert.equal(h.applied, 1);
    assert.equal(h.controller.getState().status, 'ready');
  } finally {
    previous.resolve(h.model);
    current.resolve(h.model);
    await Promise.all([previousScan, currentScan]);
    h.controller.dispose();
  }
});

// Scenario: the independent blessing reader owns its page. Purpose: the DOM controller does not request the skills index or pin that domain.
test('UnitT90_祝福閱讀器頁不載入技能索引', async () => {
  let calls=0; const h=releaseHarness(async()=>{calls++;return null;}); h.document.location.pathname='/weapon-blessing-traits';
  await h.controller.start(); assert.equal(calls,0); assert.equal(h.controller.getState().reason,'no-matching-presentation'); h.controller.dispose();
});


// Scenario: an already translated SPA navigates to the independent blessing reader. Purpose: restore and stop the prior page before the reader takes over.
test('UnitT95_轉至祝福頁先還原先前翻譯', async () => {
  const h=releaseHarness(); await h.controller.start(); h.document.location.pathname='/weapon-blessing-traits'; await h.controller.scan();
  assert.equal(h.restored,1); assert.equal(h.controller.getState().reason,'identity-changed'); h.controller.dispose();
});


// Scenario: a translated build editor loses its selected patch. Purpose: restore the translation and stop until explicitly enabled again.
test('UnitT97_編輯器已選版本消失即還原', async () => {
  const h=releaseHarness(); h.document.location.pathname='/build-editor'; h.setPatch({status:'selected',label:'Patch A'}); await h.controller.start();
  assert.equal(h.applied,1); h.setPatch({status:'absent'}); await h.controller.scan(); assert.equal(h.restored,1); assert.equal(h.controller.getState().reason,'patch-selection-changed'); h.controller.dispose();
});
// Scenario: a card resolves after its request while hundreds of peers share the page. Purpose: validate the live card in its local subtree rather than recollecting the whole page per result.
test('UnitT98_單卡套用前只重查其父節點', async () => {
  const data=snapshot(), model=presentation.buildSkillViewModels(data)[0]; const seen=[];
  const parent={querySelectorAll:()=>[]}, anchor={isConnected:true,parentElement:parent};
  const slot={anchor,identityKey:'one',nameElement:{contains:()=>true},descriptionElement:{contains:()=>true}};
  const observation={structure:'gameslantern-ability-card-v1',name:model.nativeName,description:model.nativeDescription};
  const document={location:{pathname:'/abilities'},querySelectorAll:()=>[],contains:node=>node===anchor};
  const adapter={selectedPatchLabel:()=>({status:'absent'}),collectSkillSlots:scope=>{seen.push(scope);return [slot];},collectWeaponSlots:()=>[],observe:()=>observation,
    applySkill:()=>({anchor,identityKey:'one',changes:[{node:{isConnected:true,nodeValue:'zh'},writtenValue:'zh'}]}),restore(){}};
  const releaseResolver={initialize:async()=>({status:'ready',identity:data.identity}),findSkill:async()=>model,findWeapon:async()=>null};
  const controller=createDomController({document,adapter,releaseResolver}); await controller.start();
  assert.deepEqual(seen,[document,parent]); controller.dispose();
});


// Scenario: the editor tooltip appears before its patch control, then a single selected patch arrives. Purpose: preload only while absent and translate automatically once selection is known.
test('UnitT99_編輯器等待唯一版本選擇再翻譯', async () => {
  let reads=0; let h; h=releaseHarness(async()=>{reads++;return h.model;}); h.document.location.pathname='/build-editor';
  await h.controller.start(); assert.equal(reads,0); assert.equal(h.applied,0); assert.equal(h.controller.getState().stopped,false);
  h.setPatch({status:'selected',label:'Patch A'}); await h.controller.scan(); assert.equal(reads,1); assert.equal(h.applied,1); h.controller.dispose();
});




}
