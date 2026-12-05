const test=require('node:test'); const assert=require('node:assert/strict'); const path=require('node:path'); const fs=require('node:fs'); const {createHash}=require('node:crypto');
const {loadRuntime,createPrivateProfileRoot,removePrivateProfileRoot}=require('../w10/browser-runtime.cjs');
const {displayFixture}=require('../helpers/source-data-display.cjs'); const {detailHtml}=require('../helpers/source-data-browser.cjs');
const {skillTransport}=require('../helpers/source-data-server.cjs'); const {buildDevExtension}=require('../../scripts/shared/build-dev-extension.cjs');
// Scenario: Given the real MV3 release worker and client, a fixture-backed native page loads and toggles the translated skill.
// Purpose: Verify production resolver and messages end to end without external network access.
test('InterT10_MV3單檔資料自動顯示與還原原文',async t=>{
 let runtime;try{runtime=loadRuntime();}catch(e){t.skip(e.message);return;}
 const data=displayFixture(), encode=x=>JSON.stringify(x,null,2)+'\n', hash=x=>createHash('sha256').update(x).digest('hex');
 const web=skillTransport(data,{editIndex(index){for(const row of index.items){const item=data.skills.items.find(x=>x.id===row.id);row.sourceNameKey=item.source?.text?.keys?.name ?? null;}}, editManifest(m){m.source={repository:'SyuanTsai/DarkTide-Source-Data',commit:'a'.repeat(40),dataSchemaVersion:data.terms.schemaVersion,textBatch:data.terms.textBatch};m.files.sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0);}});
 const oldBase=web.manifestPath.slice(0,-'manifest.json'.length),manifest=JSON.parse(web.routes[web.manifestPath].body);delete manifest.dataRevision;
 const terms=encode(data.terms);manifest.files.push({kind:'terms',path:'domains/terms.json',sizeBytes:Buffer.byteLength(terms),sha256:hash(terms),dependencies:[]});
 manifest.files.sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0);manifest.dataRevision=hash(encode(manifest));
 const base='/data/'+manifest.dataRevision+'/',routes={};for(const [url,route] of Object.entries(web.routes))if(url.startsWith(oldBase)&&url!==web.manifestPath)routes[base+url.slice(oldBase.length)]=route.body;
 routes[base+'domains/terms.json']=terms;const body=encode(manifest);routes[base+'manifest.json']=body;
 routes['/version.json']=encode({schema_version:3,game_version:manifest.gameVersion,data_revision:manifest.dataRevision,game_releases:[{game_version:manifest.gameVersion,data_revision:manifest.dataRevision,manifest_path:base+'manifest.json',manifest_sha256:hash(body)}]});
 const built=buildDevExtension(),profile=createPrivateProfileRoot(),workerPath=path.join(built.extensionPath,'shared','service-worker.js');
 let source=fs.readFileSync(workerPath,'utf8');const anchor='      fetchImpl: root.fetch.bind(root)';assert.equal(source.split(anchor).length,2);
 source=source.replace(anchor,`      fetchImpl: async url => { const routes=${JSON.stringify(routes)}, body=routes[new URL(url).pathname]; const r=new Response(body,{status:body===undefined?404:200,headers:{'content-type':'application/json'}}); return {status:r.status,ok:r.ok,redirected:false,url,headers:r.headers,body:r.body}; }`);fs.writeFileSync(workerPath,source);
 let context;try{
  context=await runtime.playwright.chromium.launchPersistentContext(profile,{executablePath:runtime.executablePath,headless:true,args:['--disable-extensions-except='+built.extensionPath,'--load-extension='+built.extensionPath]});
  await context.route('**/*',route=>route.request().url()==='https://darktide.gameslantern.com/abilities/example'?route.fulfill({contentType:'text/html',body:detailHtml(data)}):route.abort());
  const page=await context.newPage();await page.goto('https://darktide.gameslantern.com/abilities/example');
  await page.waitForFunction(()=>document.querySelector('.text-lg')?.textContent==='範例', null, {timeout:5000});
  const text=await page.locator('[data-w11-owned="controls"]').textContent();assert.match(text,/9\.8\.7/);assert.doesNotMatch(text,/0000000|example-batch/);
  await page.getByRole('button',{name:'切回原文',exact:true}).click();assert.equal(await page.locator('.text-lg').textContent(),'Example');
 }finally{if(context)await context.close();removePrivateProfileRoot(profile);}
});
