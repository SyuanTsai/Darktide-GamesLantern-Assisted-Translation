const test=require('node:test'); const assert=require('node:assert/strict');
const {loadRuntime}=require('../w10/browser-runtime.cjs');const {displayFixture}=require('../helpers/source-data-display.cjs');
const {files,detailHtml,source}=require('../helpers/source-data-browser.cjs');
// Scenario: a local response mirrors the supported ability detail DOM. Purpose: actual browser observation, safe translation, new identity display and original restoration.
test('InterT10_真實DOM顯示新格式與還原',async t=>{
 let runtime;try{runtime=loadRuntime();}catch(e){t.skip(e.message);return;}
 const browser=await runtime.playwright.chromium.launch({executablePath:runtime.executablePath,headless:true});
 try{
  const context=await browser.newContext();const data=displayFixture();
  for(const doc of Object.values(data))doc.schemaVersion='1.1.0';
  data.weapons.items=require('../helpers/source-data-fixture-11.cjs').fixture11().weapons.items;
  data.weapons.items[0].values.damageProfiles=structuredClone(require('../fixtures/damage-profiles-examples.json')[1].values.damageProfiles);
  await context.route('**/*',route=>route.request().resourceType()==='document'?route.fulfill({contentType:'text/html',body:detailHtml(data)}):route.abort());
  const page=await context.newPage();await page.goto('https://darktide.gameslantern.com/abilities/example');
  // No extension runtime is present, so content-entry exports without auto-start.
  for(const f of files)await page.addScriptTag({content:source(f)});
  const result=await page.evaluate(async data=>{
   const snapshot=W10SourceDataContract.validateSnapshot({current:data.current,documents:Object.fromEntries(['skills','weapons','blessings','terms'].map(k=>[k,data[k]]))});
   const adapter=W11DomAdapter.createDomAdapter({document});const resolver=W16ProductionDataset.createProductionDatasetResolver({loadSnapshot:async()=>({status:'ready',identity:snapshot.identity,snapshot})});
   const evidence=W11ContentEntry.createNativeEvidenceProvider({document,adapter});
   const controller=W11DomController.createDomController({document,adapter,identityResolver:resolver,getNativeSnapshotBytes:evidence,client:{initialize:async()=>({status:'ready',identity:snapshot.identity,snapshot})}});
   await controller.start();const translated=document.querySelector('.text-lg').textContent,details=document.querySelector('[data-w11-owned="details"]').textContent;
   await controller.setEnabled(false);const restored=document.querySelector('.text-lg').textContent;controller.dispose();return {translated,details,restored};
  },data);
  assert.equal(result.translated,'範例');assert.equal(result.restored,'Example');assert.match(result.details,/勘誤/);assert.doesNotMatch(result.details,/old → new|default_autogun_assault|700/);
 }finally{await browser.close();}
});

// Scenario: inline name and official corrections survive repeated scans, then a site structure change invalidates the slot. Purpose: prevent observer-driven translation loops and preserve strict structure checks.
test('InterT20_內嵌勘誤重掃穩定且原站變更還原',async t=>{
 let runtime;try{runtime=loadRuntime();}catch(e){t.skip(e.message);return;}
 const browser=await runtime.playwright.chromium.launch({executablePath:runtime.executablePath,headless:true});
 try {
  const data=displayFixture();
  for(const field of ['name','official']) {
   const text=field==='name'?'範例':'中文';
   data.skills.items[0].errata=[{locale:'zh',official:text,corrected:'修正',valueRefs:['/values/params/bonus'], sources: [{ path: 'source.lua', line: 1 }],anchor:{field,locale:'zh',text,occurrence:1}}];
   const context=await browser.newContext(); await context.route('**/*',route=>route.request().resourceType()==='document'?route.fulfill({contentType:'text/html',body:detailHtml(data)}):route.abort());
   const page=await context.newPage(); await page.goto('https://darktide.gameslantern.com/abilities/example');
   for(const f of files) await page.addScriptTag({content:source(f)});
   const result=await page.evaluate(async data=>{
    const snapshot=W10SourceDataContract.validateSnapshot({current:data.current,documents:Object.fromEntries(['skills','weapons','blessings','terms'].map(k=>[k,data[k]]))});
    const adapter=W11DomAdapter.createDomAdapter({document}); let resolutions=0;
    const controller=W11DomController.createDomController({document,adapter,identityResolver:{resolve:async()=>{resolutions++;return {status:'verified',identity:snapshot.identity};}},getNativeSnapshotBytes:()=>new Uint8Array([1]),client:{initialize:async()=>({status:'ready',snapshot,identity:snapshot.identity})}});
    await controller.start(); const states=[];
    for(let i=0;i<4;i++){await controller.scan();states.push([controller.getState().status,document.querySelectorAll('mark.glat-errata-mark').length]);}
    await new Promise(resolve=>setTimeout(resolve,50)); const before=resolutions; await new Promise(resolve=>setTimeout(resolve,50)); const stable=resolutions===before;
    const unexpected=document.createElement('em'); unexpected.textContent='site'; document.querySelector('.text-lg').append(unexpected);
    await controller.scan(); const changed=[controller.getState().status,document.querySelectorAll('mark.glat-errata-mark').length];
    await controller.setEnabled(false); const restored=document.querySelectorAll('mark.glat-errata-mark').length; controller.dispose();
    return {states,stable,changed,restored};
   },data);
   assert.deepEqual(result.states,Array.from({length:4},()=>['ready',1])); assert.equal(result.stable,true); assert.deepEqual(result.changed,['original',0]); assert.equal(result.restored,0);
   await context.close();
  }
 }finally{await browser.close();}
});

// Scenario: the build editor removes a skill's native tooltip as the pointer leaves its icon.
// Purpose: keep the matched details reachable, scrollable and dismissible without changing native clicks.
test('InterT30_滑鼠從技能圖示移到提示框仍可展開詳細說明', async t => {
  let runtime;
  try { runtime = loadRuntime(); } catch (error) { t.skip(error.message); return; }
  const browser = await runtime.playwright.chromium.launch({ executablePath: runtime.executablePath, headless: true });
  try {
    // Given the build editor's tooltip shape and lifetime, with two different skill details.
    const data = displayFixture();
    data.skills.items[0].explanation.effect = Array.from({ length: 35 }, (_, index) => `第一項效果 ${index + 1}`).join('\n');
    data.skills.items[1].name.zh = '另一項';
    data.skills.items[1].official = { en: 'Other English description.\n\nAnother paragraph.', zh: '另一項中文描述。\n\n另一個段落。' };
    data.skills.items[1].explanation.effect = '第二項效果';
    const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
    await page.route('**/*', route => route.fulfill({ contentType: 'text/html', body: `<!doctype html>
      <meta charset="utf-8">
      <style>
        .talent { position: fixed; top: 350px; }
        #first { left: 325px; } #second { left: 620px; }
        .fixed { position: fixed; width: 320px; bottom: 258px; padding: 16px; background: #233022; color: white; }
        .pointer-events-none { pointer-events: none; }
      </style>
      <main id="darktide-build-editor">
        <h2>Talent Tree Patch</h2><div><button class="bg-primary/20">Live</button></div>
        <button id="first" class="talent">First skill</button>
        <button id="second" class="talent">Second skill</button>
        <output>0</output>
      </main>` }));
    await page.goto('https://darktide.gameslantern.com/build-editor');
    await page.addStyleTag({ content: source('display.css') });
    for (const file of files) await page.addScriptTag({ content: source(file) });
    await page.evaluate(data => {
      const root = document.querySelector('main');
      const output = root.querySelector('output');
      for (const [index, trigger] of Array.from(root.querySelectorAll('.talent')).entries()) {
        const item = data.skills.items[index];
        let tooltip;
        trigger.addEventListener('pointerenter', () => {
          tooltip = document.createElement('div');
          tooltip.className = 'fixed max-w-sm w-full pointer-events-none';
          tooltip.style.left = `${index ? 450 : 220}px`;
          const name = document.createElement('div');
          name.className = 'text-lg';
          name.textContent = item.name.en;
          const description = document.createElement('div');
          description.className = 'font-normal';
          for (const [paragraphIndex, paragraph] of item.official.en.split('\n\n').entries()) {
            if (paragraphIndex) description.append(document.createElement('br'), document.createElement('br'));
            description.append(paragraph);
          }
          tooltip.append(name, description);
          root.append(tooltip);
        });
        trigger.addEventListener('pointerleave', () => tooltip.remove());
        trigger.addEventListener('click', () => { output.value = Number(output.value) + 1; });
      }
      const snapshot = W10SourceDataContract.validateSnapshot({
        current: data.current, documents: Object.fromEntries(['skills', 'weapons', 'blessings', 'terms'].map(key => [key, data[key]]))
      });
      const models = W11Presentation.buildSkillViewModels(snapshot);
      globalThis.controller = W11DomController.createDomController({ document, releaseResolver: {
        initialize: async () => ({ status: 'ready', identity: snapshot.identity }),
        findSkill: async observation => models.find(model => W11Presentation.matchesSkillObservation(model, observation)),
        findWeapon: async () => null
      } });
      return controller.start();
    }, data);

    // When the browser moves the pointer across the gap between the skill and the visible disclosure.
    const trigger = page.getByRole('button', { name: 'First skill' });
    await trigger.hover();
    const summary = page.locator('summary').filter({ hasText: '詳細說明' });
    assert.equal(await page.locator('.fixed').count(), 1);
    await summary.waitFor({ state: 'visible', timeout: 2500 });
    const target = await summary.boundingBox();
    await page.mouse.move(target.x + 30, target.y + target.height / 2, { steps: 12 });

    // Then the native tooltip can disappear while the correct detail remains actionable.
    assert.equal(await page.locator('.fixed').count(), 0);
    assert.equal(await summary.isVisible(), true, 'the pointer handoff removed the visible disclosure');
    await page.mouse.click(target.x + 30, target.y + target.height / 2);
    const expanded = page.locator('details[open]');
    assert.equal(await expanded.count(), 1);
    assert.match(await expanded.textContent(), /第一項效果 35/);
    const panel = page.locator('[data-w11-owned="details"]');
    await page.mouse.wheel(0, 310);
    await page.waitForFunction(() => document.querySelector('[data-w11-owned="details"]').scrollTop > 0, null, { timeout: 1500 });
    await page.keyboard.press('Escape');
    await summary.waitFor({ state: 'hidden', timeout: 1500 });

    await trigger.click();
    assert.equal(await page.locator('output').textContent(), '1');
    await summary.waitFor({ state: 'visible', timeout: 2500 });
    await summary.click();
    assert.match(await expanded.textContent({ timeout: 1500 }), /第一項效果 1/);
    await summary.click();
    assert.equal(await expanded.count(), 0);
    await summary.click();
    assert.match(await expanded.textContent({ timeout: 1500 }), /第一項效果 1/);
    await page.getByRole('button', { name: 'Second skill' }).hover();
    assert.equal(await page.locator('.fixed').count(), 1);
    await summary.waitFor({ state: 'visible', timeout: 2500 });
    await summary.click();
    const secondDetails = await expanded.textContent({ timeout: 1500 });
    assert.match(secondDetails, /第二項效果/);
    assert.doesNotMatch(secondDetails, /第一項效果/);
    await page.evaluate(() => controller.setEnabled(false));
    assert.equal(await panel.count(), 0);
    await trigger.hover();
    assert.equal(await page.locator('.text-lg').textContent(), 'Example');
  } finally { await browser.close(); }
});
