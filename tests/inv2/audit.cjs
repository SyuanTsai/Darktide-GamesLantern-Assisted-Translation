'use strict';
// Diagnostic only: uses unchanged 0.2.34 modules. Expansion below constructs
// synthetic website input and numeric classifications; it is never a production fix.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { loadRuntime } = require('../w10/browser-runtime.cjs');
const { files, source } = require('../helpers/source-data-browser.cjs');
const root = path.resolve(__dirname, '../..');
const fixturePath = path.join(__dirname, 'fixtures/source-skills.json');
const numeric = s => [...String(s ?? '').matchAll(/[+-]?\d+(?:\.\d+)?%?/g)].map(m => m[0]);
function classify(en, zh) {
  const a = numeric(en), b = numeric(zh);
  const same = JSON.stringify(a) === JSON.stringify(b);
  const multiset = JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());
  const repeated = new Set(a).size < a.length || new Set(b).size < b.length;
  return { category: repeated ? 'D' : !multiset ? 'C' : same ? 'A' : 'B',
    relation: same ? 'same-sequence' : multiset ? 'same-multiset' : 'different-multiset', enNumbers: a, zhNumbers: b, repeated };
}
function expand(text, item, locale, items) {
  const unresolved = [];
  const expanded = String(text ?? '').replace(/\{([^}:]+)(?::([^}]+))?\}/g, (token, key, format) => {
    const p = item.values.params[key];
    if (!p || p.unknown || (format && format !== '%s')) { unresolved.push({key, reason:'missing-unknown-or-format'}); return token; }
    let v = p.value;
    if (Array.isArray(v)) {
      if (v.length && v.every(x => x === v[0])) v = v[0];
      else { unresolved.push({key, reason:'multiple-values-no-approved-selection', value:v}); return token; }
    }
    if (typeof v === 'string' && v.startsWith('loc_')) {
      const matches = items.filter(x => x.source?.text?.keys?.name === v);
      const names = [...new Set(matches.map(x => x.name[locale]).filter(Boolean))];
      if (names.length === 1) return names[0];
      unresolved.push({key, reason:'localization-key-unresolved', value:v}); return token;
    }
    if (!['number','string','boolean'].includes(typeof v)) { unresolved.push({key,reason:'non-scalar'}); return token; }
    return String(v) + (p.unit === 'percent' ? '%' : '');
  });
  return {text:expanded,unresolved};
}
async function main() {
  const input = JSON.parse(fs.readFileSync(fixturePath));
  // Keep exact renderer inputs and provenance; exclude unrelated mechanics and large codeRefs.
  if (!input.provenance.projected) {
    input.provenance.projected = true;
    input.provenance.originalSkillsSha256 = crypto.createHash('sha256').update(JSON.stringify(input.documents.skills)).digest('hex');
    input.provenance.projection = 'Preserves all 618 items and renderer-consumed fields, params and source text keys; omits mechanics/codeRefs. Original transport validated by production loader.';
    input.documents.skills.items = input.documents.skills.items.map(x => ({id:x.id,key:x.key,name:x.name,official:x.official,
      values:{params:x.values.params,archetype:x.values.archetype,nodeType:x.values.nodeType},explanation:x.explanation,errata:x.errata,
      ...(x.aliases ? {aliases:x.aliases} : {}),source:{commit:x.source.commit,text:x.source.text}}));
    fs.writeFileSync(fixturePath, JSON.stringify(input,null,2)+'\n');
  }
  const items = input.documents.skills.items;
  const rows = items.map(item => {
    const en = expand(item.official.en,item,'en',items), zh = expand(item.official.zh,item,'zh',items);
    return {id:item.id,name:item.name.en,english:item.official.en,chinese:item.official.zh,
      expandedEnglish:en.text,expandedChinese:zh.text,unresolved:[...en.unresolved,...zh.unresolved],
      numeric:en.unresolved.length || zh.unresolved.length ? {category:'unanswered',reason:'未有足夠資料唯一展開模板；不猜測階級或文字'} : classify(en.text,zh.text),
      sourceTemplate: /[{}]/.test(item.official.en),simulation:null};
  });
  const runtime = loadRuntime();
  const browser = await runtime.playwright.chromium.launch({executablePath:runtime.executablePath,headless:true});
  let walk, controls, surfaces, resolvedControl;
  try {
    const context = await browser.newContext({serviceWorkers:'block',acceptDownloads:false});
    await context.route('**/*',route => route.request().resourceType() === 'document'
      ? route.fulfill({contentType:'text/html',body:'<!doctype html><html><body></body></html>'}) : route.abort());
    const page = await context.newPage();
    await page.goto('https://darktide.gameslantern.com/build-editor');
    for (const file of files) await page.addScriptTag({content:source(file)});
    const result = await page.evaluate(async ({input,rows}) => {
      const snapshot = {identity:input.identity,documents:input.documents};
      const models = W11Presentation.buildSkillViewModels(snapshot);
      const numberRe = /[+-]?\d+(?:\.\d+)?%?/g;
      const escape = s => s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
      function build(model,text,{breaks='native',kind='build',category=false}={}) {
        document.body.replaceChildren();
        const parent = document.createElement('main'); document.body.append(parent);
        if(kind==='build')parent.id='darktide-build-editor';
        const anchor=document.createElement(kind==='card'?'a':'div'); parent.append(anchor);
        if(kind==='build')anchor.className='fixed max-w-sm w-full pointer-events-none';
        if(kind==='global')anchor.id='gameslantern-tooltip';
        if(kind==='detail')anchor.className='shadow-md border max-w-sm';
        if(kind==='card'){anchor.className='flex items-center gap-2';anchor.href='/abilities/inv2';anchor.append(document.createElement('img'));}
        const content=document.createElement('div');anchor.append(content);
        if(category){const c=document.createElement('div');c.dataset.inv2Category='synthetic';c.textContent='Passive';anchor.prepend(c);}
        const nameElement=document.createElement('div');nameElement.className=kind==='card'?'font-teko':'text-lg';nameElement.textContent=model.nativeName;content.append(nameElement);
        const descriptionElement=document.createElement('div');descriptionElement.className=kind==='card'?'text-xs':'font-normal leading-5';content.append(descriptionElement);
        const markup=escape(text).replace(numberRe,m=>'<span style="color:rgb(226, 199, 126)">'+m+'</span>').replaceAll('\n','<br>');
        descriptionElement.innerHTML=markup;
        if(breaks==='contract' && !descriptionElement.querySelector('br')) descriptionElement.append(document.createElement('br'),document.createElement('br'));
        return {anchor,nameElement,descriptionElement,tooltip:kind==='build'||kind==='global',detail:kind==='detail',identityKey:'inv2'};
      }
      async function run(model,text,options={}) {
        history.replaceState(null,'',options.route || '/build-editor');
        const slot=build(model,text,options),adapter=W11DomAdapter.createDomAdapter({document});
        const before={name:slot.nameElement.textContent,description:slot.descriptionElement.textContent,html:slot.anchor.outerHTML};
        const observation=adapter.observe(slot),collected=adapter.collectSkillSlots(document);
        const matches=W11Presentation.findMatchingModels(models,observation,W11Presentation.matchesSkillObservation);
        const evidence=W11ContentEntry.createNativeEvidenceProvider({document,adapter});
        const resolver=W16ProductionDataset.createProductionDatasetResolver({loadSnapshot:async()=>({status:'ready',snapshot,identity:snapshot.identity})});
        const bytes=await evidence();const proof=await resolver.resolve(bytes);
        const controller=W11DomController.createDomController({document,adapter,identityResolver:resolver,getNativeSnapshotBytes:evidence,
          client:{initialize:async()=>({status:'ready',snapshot,identity:snapshot.identity})}});
        await controller.start();
        const after={name:slot.nameElement.textContent,description:slot.descriptionElement.textContent,html:slot.anchor.outerHTML,
          category:slot.anchor.querySelector('[data-inv2-category]')?.textContent ?? null,
          spans:[...slot.descriptionElement.querySelectorAll('span')].map(e=>({text:e.textContent,color:e.style.color}))};
        const state=controller.getState();controller.dispose();
        // Independent adapter call localizes the earliest field-level guard even when
        // the production identity resolver has already prevented controller application.
        const directSlot=build(model,text,options),direct=adapter.applySkill(directSlot,model);
        const directResult={record:!!direct,name:directSlot.nameElement.textContent,description:directSlot.descriptionElement.textContent,
          html:directSlot.anchor.outerHTML,spans:[...directSlot.descriptionElement.querySelectorAll('span')].map(e=>e.textContent)};
        const output={slotCount:collected.length,observation,exactNative:W11Presentation.visibleText(observation.description)===W11Presentation.visibleText(model.nativeDescription),
          aliasMatch:W11NativeIdentity.matchAlias(model.aliases,observation),
          paragraphEvidence:{brCount:slot.descriptionElement.querySelectorAll('br').length,targetParagraphs:typeof model.translatedDescription==='string'?model.translatedDescription.split('\n\n').length:0},
          uniqueMatchCount:matches.length,proof,state,translatedDescriptionAvailable:model.translatedDescription!==null,translationParams:model.translationParams,
          nameTranslated:after.name!==before.name,descriptionTranslated:after.description!==before.description,
          before,after,direct:directResult};
        if(direct)adapter.restore(direct);
        return output;
      }
      const simulations=[];
      const compact=output=>({slotCount:output.slotCount,proof:output.proof.status,state:output.state.status,
        nameTranslated:output.nameTranslated,descriptionTranslated:output.descriptionTranslated});
      for(let i=0;i<rows.length;i++) {
        const row=rows[i],model=models[i];
        // Unknown expansion cannot represent an actual numeric website DOM; still
        // exercise the modules on a literal template and label it diagnostic-only.
        const output=await run(model,row.expandedEnglish,{breaks:'contract'});
        const surfaceResults={buildTooltip:compact(output)};
        for(const [key,options] of [
          ['abilityDetail',{kind:'detail',route:'/abilities/inv2',breaks:'contract'}],
          ['abilityCard',{kind:'card',route:'/abilities',breaks:'contract'}],
          ['abilityGlobalTooltip',{kind:'global',route:'/abilities',breaks:'contract'}]
        ])surfaceResults[key]=compact(await run(model,row.expandedEnglish,options));
        surfaceResults.classes={entrySupported:W11ContentEntry.isSupportedPage({origin:location.origin,pathname:'/classes/arbites'}),
          nameTranslated:false,descriptionTranslated:false,reason:'UNSUPPORTED_ENTRY_ROUTE'};
        simulations.push({id:row.id,synthetic:true,inputFullyExpanded:row.unresolved.length===0,
          actualNumericDomTranslation:row.unresolved.length ? null : output.descriptionTranslated,
          literalOrExpandedSimulationTranslated:output.descriptionTranslated,slotCount:output.slotCount,
          exactNative:output.exactNative,uniqueMatchCount:output.uniqueMatchCount,proof:output.proof.status,state:output.state,
          translatedDescriptionAvailable:output.translatedDescriptionAvailable,
          directAdapterDescriptionTranslated:output.direct.description!==output.before.description,
          surfaces:surfaceResults,
          reason:!output.slotCount?'DOM_CONTRACT_REQUIRES_EXACTLY_TWO_ADJACENT_BR':!output.exactNative?'NATIVE_TEMPLATE_VS_EXPANDED_TEXT':!output.translatedDescriptionAvailable?'ZH_TEMPLATE_REJECTED_BY_SAFE_TEXT':!output.descriptionTranslated?'PARAGRAPH_COUNT_OR_AMBIGUOUS_MODEL':'translated'});
      }
      const wi=rows.findIndex(x=>x.name==='Walk It Off');
      const walk=await run(models[wi],rows[wi].expandedEnglish,{breaks:'contract',category:true});
      const walkLiteral=await run(models[wi],rows[wi].expandedEnglish,{breaks:'native',category:true});
      const successIndices=rows.map((x,i)=>({x,i})).filter(({x})=>!x.sourceTemplate && x.english.includes('\n\n')).slice(0,2);
      const failedIndices=rows.map((x,i)=>({x,i})).filter(({x})=>x.numeric.category==='A'&&x.sourceTemplate&&!x.unresolved.length).slice(0,2);
      const controls={success:[],sameOrderFailures:[]};
      for(const {x,i} of successIndices)controls.success.push({id:x.id,name:x.name,result:await run(models[i],x.expandedEnglish,{breaks:'native'})});
      for(const {x,i} of failedIndices)controls.sameOrderFailures.push({id:x.id,name:x.name,numeric:x.numeric,result:await run(models[i],x.expandedEnglish,{breaks:'contract'})});
      // Counterfactual diagnostic only: pre-resolved model is a test input, never
      // substituted into production snapshots or counted as a successful real item.
      const resolved={...models[wi],nativeDescription:rows[wi].expandedEnglish,translatedDescription:rows[wi].expandedChinese};
      const slot=build(resolved,rows[wi].expandedEnglish);const adapter=W11DomAdapter.createDomAdapter({document});
      const record=adapter.applySkill(slot,resolved);
      const resolvedControl={counterfactual:true,record:!!record,html:slot.anchor.outerHTML,
        description:slot.descriptionElement.textContent,spans:[...slot.descriptionElement.querySelectorAll('span')].map(e=>e.textContent),translationParams:resolved.translationParams};
      return {simulations,walk,walkLiteral,controls,resolvedControl};
    },{input,rows});
    rows.forEach((x,i)=>x.simulation=result.simulations[i]);
    ({walk,controls,resolvedControl}=result);
    walk.literalNoParagraphBreaks=result.walkLiteral;
    // Run the same input through the unchanged entry route gate and resolver on
    // all requested surfaces, without claiming that generated DOM was live-captured.
    surfaces=[];
    for(const route of ['/abilities/walk-it-off','/classes/arbites','/build-editor']) {
      await page.goto('https://darktide.gameslantern.com'+route);
      for(const file of files)await page.addScriptTag({content:source(file)});
      const surface=await page.evaluate(({input,walk})=>{
        const supported=W11ContentEntry.isSupportedPage(location);
        const snapshot={identity:input.identity,documents:input.documents};
        document.body.innerHTML='<main id="darktide-build-editor">'+walk.before.html+'</main>';
        const adapter=W11DomAdapter.createDomAdapter({document});
        return {supported,slots:adapter.collectSkillSlots(document).length,
          nativeMatch:W11Presentation.matchesSkillObservation(W11Presentation.buildSkillViewModels(snapshot).find(x=>x.nativeName==='Walk It Off'),walk.observation)};
      },{input,walk});
      surfaces.push({route,...surface});
    }
    await context.close();
  } finally {await browser.close();}
  const counts={A:0,B:0,C:0,D:0,unanswered:0};
  const stats={total:rows.length,templates:rows.filter(x=>x.sourceTemplate).length,categories:counts,
    knownNumericDom:0,notTranslatedKnownNumericDom:0,unknownNumericDom:0,controllerSimulations:rows.length,
    controllerSurfaceSimulations:rows.length*4,classesRouteChecks:rows.length};
  for(const row of rows){counts[row.numeric.category]++;if(row.simulation.actualNumericDomTranslation===null)stats.unknownNumericDom++;else{stats.knownNumericDom++;if(!row.simulation.actualNumericDomTranslation)stats.notTranslatedKnownNumericDom++;}}
  const output={status:'partial',generatedAt:new Date().toISOString(),identity:input.identity,
    assumptions:['全部 DOM 為合成，未取得網站實際 DOM；不聲稱是逐頁實測。','測試展開只接受 %s、已知 scalar、所有元素相同的 array；loc_ 僅使用唯一已知技能 name。','百分比依 params.unit=percent 加 %；不把測試展開當成 production 實作或已核准文案。','D 優先於 C/A/B；另存 relation 供檢視重疊。無法唯一展開者標 unanswered，絕不猜階級。','contract 模式只在無 BR 時追加兩個空 BR，以測試 shape 後續關卡；另列原始單段 DOM 的 shape 拒絕。'],
    stats,walk,controls,resolvedControl,surfaces,rows,
    affectedBCD:rows.filter(x=>['B','C','D'].includes(x.numeric.category)&&x.simulation.actualNumericDomTranslation===false),
    unanswered:rows.filter(x=>x.numeric.category==='unanswered').map(x=>({id:x.id,unresolved:x.unresolved}))};
  // Scenario: all public skill inputs run against unchanged production modules.
  // Purpose: make this diagnostic fail if rows are omitted or its claimed evidence is contradicted.
  assert.equal(rows.length,items.length);
  assert.ok(rows.every(x=>x.simulation && Object.keys(x.simulation.surfaces).length===5));
  assert.equal(walk.descriptionTranslated,false);
  assert.equal(walk.translatedDescriptionAvailable,false);
  assert.equal(walk.proof.status,'unknown');
  assert.equal(controls.success.length,2);
  assert.ok(controls.success.every(x=>x.result.descriptionTranslated));
  assert.equal(controls.sameOrderFailures.length,2);
  assert.ok(controls.sameOrderFailures.every(x=>!x.result.descriptionTranslated));
  assert.deepEqual(resolvedControl.spans,['','','']);
  fs.writeFileSync(path.join(__dirname,'audit-results.json'),JSON.stringify(output,null,2)+'\n');
  fs.writeFileSync(path.join(__dirname,'fixtures/walk-it-off.synthetic.html'),
    '<!doctype html>\n<!-- Synthetic fixture from inv2 spec text and repository shape contract; not a live capture. Passive is an unverified test-only category label. -->\n<main id="darktide-build-editor">'+walk.literalNoParagraphBreaks.before.html+'</main>\n');
  console.log(JSON.stringify({stats,walk:{slotCount:walk.slotCount,proof:walk.proof,nameTranslated:walk.nameTranslated,descriptionTranslated:walk.descriptionTranslated,translatedDescriptionAvailable:walk.translatedDescriptionAvailable},successControls:controls.success.map(x=>({name:x.name,translated:x.result.descriptionTranslated})),resolvedControl}));
}
main().catch(e=>{console.error(e.stack);process.exitCode=1;});
module.exports={classify,expand};
