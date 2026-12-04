'use strict';
// Generates the two explicitly requested review artifacts; never changes production files.
const fs=require('node:fs');
const path=require('node:path');
const {execFileSync}=require('node:child_process');
const root=path.resolve(__dirname,'../..');
const outputBase=path.resolve(root,'../GLAT-numeric-reorder.inv2');
const audit=JSON.parse(fs.readFileSync(path.join(__dirname,'audit-results.json')));
const fixture=JSON.parse(fs.readFileSync(path.join(__dirname,'fixtures/source-skills.json')));
const git=(...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8'}).trim();
const ref=(file,line)=>({file,line,revision:'b125e32b84e947fa9baaffa8d5e83b33a25e74b7'});
const r=(name,line)=>ref('extension/shared/'+name+'.js',line);
const logs=[['test:w11','w11-results.log'],['test:w10:unit','w10-results.log'],['test:w16:package','w16-results.log'],['node --test tests/w11/review6.test.cjs','review6-results.log']];
const tests=logs.map(([command,file])=>{
 const text=fs.readFileSync(path.join(__dirname,file),'utf8');
 const sum=key=>[...text.matchAll(new RegExp('(?:ℹ |# )'+key+' (\\d+)','g'))].reduce((a,m)=>a+Number(m[1]),0);
 return {command,pass:sum('pass'),fail:sum('fail'),skipped:sum('skipped'),log:'tests/inv2/'+file};
});
const countFor=category=>{
 const xs=audit.rows.filter(x=>x.numeric.category===category);
 return {total:xs.length,notTranslated:xs.filter(x=>x.simulation.actualNumericDomTranslation===false).length,
   translated:xs.filter(x=>x.simulation.actualNumericDomTranslation===true).length,
   unanswered:xs.filter(x=>x.simulation.actualNumericDomTranslation===null).length};
};
const surfaceCounts=Object.fromEntries(['buildTooltip','abilityDetail','abilityCard','abilityGlobalTooltip','classes'].map(key=>{
 if(key==='classes')return [key,{routeChecks:618,notTranslated:618,unanswered:0,reason:'所有 classes 路由均在入口被拒絕，與數字展開無關。'}];
 const known=audit.rows.filter(x=>!x.unresolved.length);
 return [key,{simulated:618,knownNumericDom:known.length,translated:known.filter(x=>x.simulation.surfaces[key].descriptionTranslated).length,
  notTranslated:known.filter(x=>!x.simulation.surfaces[key].descriptionTranslated).length,unansweredNumericDom:88}];
}));
const architecture=[
 ['loader：固定公開 current.json；讀 Web manifest、skills shards 與 weapon-series index，驗 hash／identity／schema。',r('loader',7),r('loader',312),r('loader',339),r('loader',417),r('loader',573)],
 ['client／document-session：從 worker 取 snapshot 並重驗 digest；文件固定同一 identity。',r('client',82),r('client',129),r('document-session',10)],
 ['content-entry：收集 DOM 的 patch、技能 name／description，序列化為 native evidence 並固定首份證據。',r('content-entry',96),r('content-entry',107),r('content-entry',114)],
 ['production 模式使用 production-dataset resolver；native-identity 的靜態 hash proof registry 僅在測試模式使用。',r('content-entry',217),r('native-identity',41)],
 ['native-identity.matchAlias 只信直接觀測 ID；沒有 ID 就回退到英文 name＋description 精確比對。',r('native-identity',90),r('presentation',95)],
 ['view-model 投影 official.en 原始模板；official.zh 經 safeText 過濾；translationParams 固定 {}，未代入 values.params。',r('view-model',13),r('view-model',63),r('view-model',77)],
 ['presentation 建立全部技能模型，以標準化空白後的英文 name＋description 判定唯一候選。',r('presentation',26),r('presentation',95),r('presentation',149)],
 ['production-dataset 只有至少一個唯一匹配項才回 verified；resolver 不以熟悉的 patch 名稱猜版本。',r('production-dataset',113),r('production-dataset',131)],
 ['dom-adapter 依 route／selector／兩個相鄰 BR 判斷卡片、詳情與提示框結構；nodeText 讀取 span 內外文字。',r('dom-adapter',29),r('dom-adapter',116),r('dom-adapter',147),r('dom-adapter',180)],
 ['dom-controller 驗 native evidence、固定 snapshot，逐 slot 唯一匹配後 applySkill，變更時還原。',r('dom-controller',193),r('dom-controller',240),r('dom-controller',269)],
 ['數字／黃色 span 在 adapter 以文字節點處理，並不檢查黃色 CSS；paragraphGroups 分段，planParagraphWrites 依 translationParams 找 pins。',r('dom-adapter',42),r('dom-adapter',253),r('dom-adapter',288)],
 ['pins 為零時把整段中文寫入首文字節點、清空其餘文字節點；非零 pins 仍按原 DOM 次序尋找 target 值。applySkill 最後保存還原紀錄。',r('dom-adapter',295),r('dom-adapter',300),r('dom-adapter',606)]
].map(([summary,...evidence])=>({summary,evidence}));
const failures=[
 {gate:'原始單段 DOM shape',result:'fail',actual:audit.walk.literalNoParagraphBreaks.slotCount,
  explanation:'規格提供的單段文字與三個 span 本身沒有 BR；目前 tooltip shape 必須恰有兩個相鄰 BR。未取得真實 DOM，不能宣稱實頁也沒有 BR。',evidence:[r('dom-adapter',116),r('dom-adapter',147)]},
 {gate:'補足 repo 契約 BR 的合成 DOM shape',result:'pass',actual:audit.walk.slotCount,evidence:[r('dom-adapter',147),r('dom-adapter',180)]},
 {gate:'直接觀測 alias ID',result:'fallback',actual:audit.walk.aliasMatch,
  explanation:'此 slot 未提供可直接觀測的 gameslanternId；不把 slug 當作 ID。',evidence:[r('native-identity',90)]},
 {gate:'英文描述精確相等',result:'fail',actual:audit.walk.exactNative,
  observed:audit.walk.observation.description,expected:audit.rows.find(x=>x.name==='Walk It Off').english,
  explanation:'在 shape 已通過的案例，這是第一個使正常 controller 保留英文的資料比對失敗；與數字順序無關。',evidence:[r('view-model',77),r('presentation',95)]},
 {gate:'唯一候選',result:'fail',actual:audit.walk.uniqueMatchCount,evidence:[r('presentation',149)]},
 {gate:'production native identity proof',result:'fail',actual:audit.walk.proof,evidence:[r('production-dataset',131)]},
 {gate:'controller 是否進入 snapshot initialization／逐 slot apply',result:'not-reached',actual:audit.walk.state,
  explanation:'唯一提示框無 verified proof，正常流程提前返回；下列為獨立探針，不冒稱正常流程已走到。',evidence:[r('dom-controller',215)]},
 {gate:'獨立投影探針：中文可供覆寫',result:'fail',actual:audit.walk.translatedDescriptionAvailable,
  explanation:'safeText 拒絕含大括號的中文模板，translatedDescription=null。',evidence:[r('view-model',13),r('view-model',64)]},
 {gate:'獨立 adapter 探針：模型與觀測比對',result:'fail',actual:audit.walk.direct,
  explanation:'applySkill 自身也會再次拒絕英文不匹配，不會因其他 slot 已驗證身分而跳過此關。',evidence:[r('dom-adapter',606)]},
 {gate:'段落 writes／數字 pins（正常流程）',result:'not-reached',actual:{translationParams:audit.walk.translationParams,paragraphEvidence:audit.walk.paragraphEvidence},
  explanation:'不是舊版數字順序檢查先擋住；空參數令 pins 潛在為 0。',evidence:[r('view-model',79),r('dom-adapter',619)]},
 {gate:'反事實已解析文字探針',result:'unsafe-render-confirmed',actual:audit.resolvedControl,
  explanation:'只在測試輸入提供完整英文／中文後，adapter 會把整段寫入第一文字節點，三個黃色 span 文字皆變空；此結果不列為實際翻譯成功。',evidence:[r('dom-adapter',295)]}
];
const options=[
 {id:'A',name:'在擴充功能投影與 DOM 顯示層處理命名參數，採嚴格可逆節點對照',
  repository:'Darktide-GamesLantern-Assisted-Translation',
  proposedLocations:[r('view-model',13),r('view-model',63),r('view-model',77),r('presentation',95),r('dom-adapter',116),r('dom-adapter',253),r('dom-adapter',288),r('dom-adapter',606)],
  assessment:'先從 official 模板＋values.params 建立受限、唯讀的已解析模型；保留參數 key／出現次序／單位，再對已精確驗證的英文 DOM 建立節點對應。B 類依語意 key 重排既有數字 span；無法唯一對應則整段保留英文。單段 shape 必須另有實際 DOM 證據才調整。',
  relaxSafetyChecks:false,safety:'不略過 safeText；先受限解析，再驗證完整文字。拒絕 unknown、不同多重集、無可靠語意的重複值、不支援的 DOM 或未核准文字；不得使用零 pins 整段攤平路徑。',
  sourceDataChangeRequired:false,manualApproval:'Walk It Off 已有 stamina/duration/toughness key 和值，不需人工改寫文案；未能確定階級、缺失 loc_、不明 span 對照者仍需另取得核准證據，不能猜。',
  coverage:'可涵蓋具已知單值參數與精確 DOM 對照的 A／B；D 僅在命名 token＋上下文可唯一辨識時涵蓋；C 與 88 筆未唯一展開者預設保留英文。無實作與實頁證據前不承諾確切修復筆數。',
  risks:['百分比／單位格式或遊戲階級誤選','重複數值及非數值 span 對照不唯一','SPA 變更與還原時遺失節點／樣式','目前單段 BR 契約與網站真實形狀尚待確認'],
  tests:['Walk It Off 三 span 身分、色彩、數值、中文次序與完整還原','A 同序／B 重排／C 拒絕／D 重複且歧義時拒絕','未知、多值、缺翻譯與 loc_ 未解析時保留英文','單段／兩段 DOM、三頁 surface、SPA 重掃與 patch 改變還原','不改 input、guide、article 或未核准文字；標準 w11/MV3 回歸']},
 {id:'B',name:'由 Source Data 提供核准的已解析顯示資料及命名節點對照，再由擴充功能嚴格消費',
  repository:'DarkTide-Source-Data（另一 repo／另一 WP）＋擴充功能',
  proposedLocations:[r('source-data-contract',180),r('loader',339),r('view-model',63),r('presentation',95),r('dom-adapter',288),r('dom-adapter',606)],
  sourceDataLocations:{status:'unanswered',reason:'本輪沒有分析另一 repo；不能提供未查證的 Source Data 檔案與行號。此方案跨 repo 格式、版本與核准流程須另開 WP 評估，不在本輪決定。'},
  assessment:'評估新增版本化、純資料的已解析中英文字及參數 key／occurrence／節點對應，來源端驗證數值一致，consumer 再驗證 schema、identity 和原站 DOM。僅預先解析中文仍不夠，會觸發已證實的零 pins 攤平問題。',
  relaxSafetyChecks:false,safety:'不得下發可執行 selector／程式碼，不因來源已核准而略過 consumer 的完整文字、數值與 DOM 驗證。',
  sourceDataChangeRequired:true,manualApproval:'需要新的顯示契約、來源證據與人工核准政策；C／D 的例外不能單靠值猜測。',
  coverage:'只覆蓋被核准且與網站 DOM 匹配的記錄；未有新資料前無可驗證的覆蓋率，不聲稱 618 筆都可修復。',
  risks:['跨 repo 契約與資料版本不同步','來源遊戲值與網站舊 patch 值不一致','人工維護核准資料的成本','消費端仍須保留可逆節點與獨立安全驗證'],
  tests:['來源 schema/identity/hash 與各版本相容性','缺映射／多映射／來源值與 DOM 不一致一律保留英文','A/B/C/D 全類與遊戲 patch 差異','consumer 節點身分、色彩、完整還原與 MV3 回歸']}
];
const live=['live-ability.json','live-editor.json'].map(f=>{
 const x=JSON.parse(fs.readFileSync(path.join(__dirname,'fixtures',f)));
 return {url:x.url,status:x.status,title:x.title,capturedAt:x.capturedAt,tooltipCaptured:false,reason:'Cloudflare 403；未登入、未繞過驗證'};
});
const report={
 task:'GLAT-numeric-reorder inv2',language:'zh-TW',status:'partial',generatedAt:new Date().toISOString(),
 scope:{root,branch:git('branch','--show-current'),baseline:git('rev-parse','origin/main'),version:'0.2.34',
  bootstrap:'依使用者本輪明確要求執行一次，成功；更新檢查 throttled/retryable=false，verified runtime 同步成功，無 updater。',
  fetch:'git fetch origin 成功；origin/main 未超過 b125e32，不需 merge。',
  productionChanges:false,oldLocalMainAnalyzed:false,externalWrites:false,push:false,
  execution:'沿用 tests/w11/dom-integration.test.cjs 的 Playwright 方式注入未修改的 shared modules；client 回傳已由 production loader 驗證後投影保留的技能資料。此為 browser controller／adapter 重現，不宣稱完整已安裝 Chrome extension 實頁測試。'},
 source:{url:'https://darktide.tw-syuan.com/source-data/current.json',...fixture.provenance,identity:audit.identity,fixture:'tests/inv2/fixtures/source-skills.json'},
 question1:{status:'answered',lines:architecture},
 question2:{status:'partial',conclusion:'0.2.34 合成 DOM 仍有問題，不能以「升版即解決」結案。新架構根因與舊版不同。',
  liveCapture:live,fixture:'tests/inv2/fixtures/walk-it-off.synthetic.html',assumptions:audit.assumptions,
  titleTranslated:audit.walk.nameTranslated,categoryTranslated:false,descriptionTranslated:audit.walk.descriptionTranslated,
  categoryCaveat:'Passive 只是測試用分類標籤；規格沒有提供分類實際文案，未能取得實頁，因此實頁分類結果 unanswered。新 adapter 無分類翻譯路徑。',
  noBrLiteral:audit.walk.literalNoParagraphBreaks,shapePassing:audit.walk,
  unanswered:['真實 build 規劃器 tooltip DOM 及其分類節點／標籤（403）','使用者 Chrome 安裝版本在真實頁面上的實際觀測']},
 question3:{status:'answered-for-synthetic-dom',firstFailure:'原始無 BR 的合成 DOM 先被結構檢查拒絕；補足 repo 契約 BR 後，第一個資料匹配失敗是英文模板未代入參數，native exact match=false。',
  gates:failures,controls:audit.controls,
  sameOrderAlsoAffected:true,controlCaveat:'兩個成功案例是真實 Source Data 的無模板、兩段描述（無數字，屬 A 的空序列），不是宣稱存在彩色數字的成功案例；兩個失敗對照是 A 類已知同序數值。所有模板案例也有 safeText 的獨立拒絕。'},
 question4:{status:'partial',classificationRule:'取測試用完整展開中英文字，保留正負號與 %。D 為任一語言有重複數值，優先於其他類；relation 另記同序／同多重集／不同多重集。未知或多值不猜，分類 unanswered。',
  stats:audit.stats,byCategory:Object.fromEntries(['A','B','C','D','unanswered'].map(c=>[c,countFor(c)])),
  note:'618 筆皆呼叫未修改的 controller 與 adapter，並逐筆跑四個受支援合成 surface；88 筆只能用仍含未解模板的診斷 DOM，實際數字 DOM 結果為 null。528 是 530 筆可唯一展開的合成數字 DOM 中不翻的筆數，不能當成全站實測總數。',
  entries:audit.rows,completeKnownNonTranslatingBCD:audit.affectedBCD,
  unanswered:audit.unanswered,unansweredReason:'88 筆未有足夠資料唯一展開階級陣列、unknown 或 loc_ 文字，無法給出可信數字分類與真正數字 DOM 結果。依規格停損，不推測。'},
 question5:{status:'answered-for-synthetic-dom',counts:surfaceCounts,routeChecks:audit.surfaces,
  conclusions:[
   {surface:'/abilities/... 詳情卡／/abilities 列表卡／global tooltip',conclusion:'共用同一英文匹配與 safeText／段落寫入流程；數字重排不是最早失敗。逐筆合成結果見 entries[].simulation.surfaces。',evidence:[r('dom-adapter',164),r('dom-adapter',180),r('presentation',95)]},
   {surface:'/classes/...',conclusion:'content-entry route gate 與 build manifest 未支援此路由，正常擴充功能不會啟動。不能把底層 adapter 支援某個 selector 解讀為支援 classes 頁面。',evidence:[r('content-entry',22),r('content-entry',210),ref('scripts/shared/build-dev-extension.cjs',22)]},
   {surface:'#darktide-build-editor 提示框',conclusion:'支援固定 tooltip selector；只有符合 shape 才參與同一匹配流程。Walk It Off 的數字 DOM 仍無法比對。',evidence:[r('dom-adapter',147),r('dom-controller',269)]}
  ],limitation:'未取得 live DOM，不聲稱上述合成結論已驗證網站當前所有卡片形狀。'},
 question6:{status:'assessment-only',rootCauseRepository:'主要為擴充功能的模板投影／英文比對／DOM 顯示層；Source Data 已有 Walk It Off 的中英命名模板與 1/3/10% 參數。沒有證據表明此案例一定得改來源格式。',
  options,recommendation:'建議另開修正 WP 優先評估 A：維持精確驗證，以現有命名參數建立完整文字與可逆 span 對照；先取得真實 DOM，未知或不唯一時保留英文。不要只代入中文或放寬比對。此輪不決定跨 repo 新流程，也不實作。'},
 validation:{tests,totalPassed:tests.reduce((a,x)=>a+x.pass,0),totalFailed:tests.reduce((a,x)=>a+x.fail,0),
  audit:'node tests/inv2/audit.cjs：618 筆、四個支援 surface＋classes route gate，完整性及兩成功／兩失敗控制案例 assertions 通過。',
  productionDiff:'git diff --exit-code origin/main -- extension scripts content package.json：無變更。'},
 stopLoss:{status:'stopped-with-explicit-unanswered',reasons:['公開實頁 403，不能取得真實 tooltip DOM','88 筆缺少唯一展開依據','方案 B 的另一 repo 檔案／行號未查證，留待另一 WP'],
  remainingWork:'依本輪規格記錄並停止，沒有自行擴大範圍或修改 production code。'}
};
fs.writeFileSync(outputBase+'.json',JSON.stringify(report,null,2)+'\n');
const stats=audit.stats;
const markdown=[
 '# GLAT numeric reorder inv2 唯讀盤點',
 '',
 '結論：0.2.34 在合成提示框仍有問題；不能以「只需升版」結案。未修改 production code。',
 '基準：origin/main b125e32；fetch 後未前進；分支 glat/numeric-reorder。Bootstrap 成功，未執行 updater。',
 '',
 '第一個失敗原因有兩層，須分開看：',
 '- 規格提供的單段、三個 span 若沒有 BR，先被 dom-adapter.js:116、147 的兩個相鄰 BR 契約拒絕。',
 '- 在補足該 shape 契約的合成案例，presentation.js:95–102 以原始英文模板比對已代入數字的 DOM，匹配失敗。',
 '- Walk It Off 的來源仍是 `Spending {stamina:%s} ... {toughness:%s} ... {duration:%s}s.`，不是已解析英文。',
 '- view-model.js:13、64 另會拒絕中文模板；:79 的 translationParams 固定為空，數字同序也會失敗。',
 '- 只有該提示框時，proof=unknown；標題、分類測試標籤、描述皆未翻。分類標籤屬合成，實頁分類結果未回答。',
 '',
 `資料來源：公開 Source Data ${audit.identity.gameVersion}／schema ${audit.identity.schemaVersion}／textBatch ${audit.identity.textBatch}。`,
 `Source commit：${audit.identity.sourceCommit}；共 ${stats.total} 筆，${stats.templates} 筆有模板。`,
 `已唯一展開 530 筆：A=${stats.categories.A}、B=${stats.categories.B}、C=${stats.categories.C}、D=${stats.categories.D}；其中 528 筆描述不翻、2 筆成功。`,
 'D 優先表示任一語言數值重複；同序／同多重集關係另存 JSON，避免重複計數。',
 'B/C/D 的 111 筆全部不翻，完整清單、原文、中文、數字及逐筆原因都在 JSON。',
 '其餘 88 筆缺乏唯一的階級／參數／文字展開依據：分類及實際數字 DOM 結果為 unanswered，不猜值。',
 '618 筆均跑診斷；88 筆的未解析模板 DOM 結果不能充當真正數字 DOM 的結果。',
 '',
 '兩成功對照：Equip Cartel Special、Artificer Servo-Skull（無模板、兩段描述；數字為空序列）。',
 '兩個數字同序且失敗的真實技能對照及每道關卡實際結果，見 JSON question3。',
 '四個受支援 surface 已逐筆模擬；/abilities 卡片／詳情／提示框與 build tooltip 共用失敗流程。',
 '/classes/... 未列入 content-entry route 與 manifest，正常擴充功能不啟動。',
 '',
 '反事實測試只提供已解析文字時，adapter 把整段寫入首文字節點、清空三個黃色 span；只補模板解析仍不安全。',
 '建議另開修正 WP 優先評估擴充功能層方案 A：受限解析命名參數，精確驗證後建立可逆 span 對照。',
 '不放寬數值檢查；B 依參數語意對應，C 或不確定的 D 保留英文；不得攤平成單一文字節點。',
 'Walk It Off 來源已含 stamina／duration／toughness 與已知數值，尚無證據顯示它必須修改 Source Data。',
 '方案 B 為 Source Data 新增核准顯示／節點映射資料，涉及另一 repo／另一 WP；本輪不決定跨 repo 格式。',
 '兩方案的檔案與行號、安全性、覆蓋範圍、人工資料需求、風險及測試列於 JSON question6。',
 '',
 `現有標準測試：test:w11=36、test:w10:unit=75、test:w16:package=4、review6=2；共 ${report.validation.totalPassed} 通過、0 失敗、0 skipped。`,
 '另有盤點腳本完整性與控制案例 assertions 通過；production 目錄與基準無差異。',
 '',
 '限制／停損：公開 abilities 與 build-editor 均回 Cloudflare 403，未取得 live tooltip DOM；未繞過驗證。',
 'DOM 全為依規格與 repo 契約生成的合成 fixture，不能當成目前網站實頁量測。',
 '實頁 DOM、88 筆唯一展開與方案 B 來源 repo 行號已明列 unanswered；依規格停止，不擴大範圍。',
 '只新增 tests/inv2 重現 fixture／腳本／測試證據，依規格本機 commit，不 push、不建 Issue／PR。',
 ''
].join('\n');
if(markdown.split('\n').length>60)throw Error('Summary exceeds 60 lines');
fs.writeFileSync(outputBase+'.md',markdown);
console.log(JSON.stringify({artifacts:[outputBase+'.json',outputBase+'.md'],lines:markdown.split('\n').length,passed:report.validation.totalPassed,categories:stats.categories,knownNotTranslated:stats.notTranslatedKnownNumericDom}));
