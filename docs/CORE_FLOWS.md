# 核心流程文件

本表用於防止新架構只以自己的測試驗收，而未以舊版 0.2.30 為基準造成流程退化。基準為舊版 0.2.30（本機 main b18f5ee）及新架構（origin/main）；下表是驗收要求，並非宣稱目前全部達標。

每個影響行為的 PR 合併前應重新檢查相關條目。自動檢查標準入口為 `npm run test:source-data`，也包含原生瀏覽器案例。若執行環境缺少必要的 Playwright 或瀏覽器而略過案例，請配置既有 runtime，再執行 `npm run test:w10:idb`、`npm run test:w11:dom`、`npm run test:w10:mv3` 與 `npm run test:w11:mv3`，確認案例均未略過。使用 Node.js 原生 `node:test` runner。實機檢查保留以驗證真實網站與載入時序。現行資料載入由 [client.js](../extension/shared/client.js)、[service-worker.js](../extension/shared/service-worker.js) 與 [production-dataset.js](../extension/shared/production-dataset.js) 實作；同版實作驗收來源為 [SYP-805 #14219](https://syuantsai.atlassian.net/browse/SYP-805?focusedCommentId=14219)，資料發布契約見 [SYP-809 發布契約](https://github.com/SyuanTsai/DarkTide-Web/blob/main/docs/contracts/data-publication.md)。

## 核心流程

| 編號 | 頁面 | 操作 | 應看到的結果 | 可量數字（下限或上限） | 驗證方式（自動測試／實機檢查表項目編號） | 舊版 0.2.30 基準出處（檔:函式） |
|---|---|---|---|---|---|---|
| CF-1 | 擴充功能控制面板及支援頁面 | 啟用翻譯，檢查資訊列和頁面內容 | 只有控制面板資訊列顯示擴充功能版本、遊戲版本（例如 1.13.4）、本頁已辨識處數及保留英文的具體原因；不得以可見文字顯示來源 commit、textBatch、來源連結或「未實測／未驗證來源」提示；名稱、描述、提示框、卡片及祝福閱讀器內不得有版本或來源標籤；診斷寫入 console。 | 辨識處數＝成功套用的位置數：一張卡片或一個提示框算 1，其名稱及多段描述仍為同一處。另量被改動的文字節點總數作診斷，不作驗收數字，且與辨識處數無換算關係。 | [build-tooltip](../tests/w11/build-tooltip.test.cjs) InterT10、InterT15、InterT20／RC-1 | `extension/content.js:refresh`、`extension/adapters.js:apply` |
| CF-2 | 支援頁面 | 啟用繁體，再切回原文；載入失敗後重試及載入期間切換 | 切回後與網站原文逐字相同；任何狀態均可不重新整理恢復，載入失敗後再按「啟用繁體」可重試，載入期間切換亦以最後選擇為準。 | 還原後仍被擴充功能改動的節點數為 0；逐一比對替換紀錄與網站原文。 | [dom-integration](../tests/w11/dom-integration.test.cjs) 原生 InterT10；[build-tooltip](../tests/w11/build-tooltip.test.cjs) InterT35、InterT50（legacyFixture）；[preload-retry](../tests/w11/preload-retry.test.cjs) InterT20（legacyFixture）；[release-client](../tests/w10/release-client.test.cjs) UnitT20（明細重試）、UnitT40_竄改初始化內容失敗後可重試；[dom-controller](../tests/w11/dom-controller.test.cjs) UnitT30_關閉後舊讀取不得提交（僅證明最終停用）、UnitT35_停用期間換頁或版本後首次啟用即翻譯（僅覆蓋 release fixture）／RC-2、RC-3a、RC-3b | `extension/content.js:refresh`、`extension/content.js:finish` |
| CF-3 | 支援頁面、提示框 | 啟用後 SPA 換頁、開關提示框及讓網站更新內容，再還原 | 新出現的內容會被處理；還原精確回到網站最新原文，不覆蓋網站更新過的內容。 | 還原後擴充功能留下的中文節點數為 0；依替換紀錄與網站最新原文逐節點比對，排除網站原有中文。 | [live-coverage](../tests/w11/live-coverage.test.cjs) InterT65；[tooltip-race](../tests/w11/tooltip-race.test.cjs) InterT10、InterT20、InterT72；[review6](../tests/w11/review6.test.cjs) InterT10／RC-5 | `extension/content.js:refresh`、`extension/content.js:finish` |
| CF-4 | `/abilities`、技能詳情、build 編輯器 | 檢查技能卡、詳情與天賦提示框 | 可辨識的名稱及描述顯示繁體中文，並涵蓋技能卡、詳情及提示框。 | 618 筆候選中，名稱翻譯至少 494 筆、描述至少 487 筆；來源 SYP-804 留言 13861 的 astra review，舊版基準 618。舊版 618 與新版 494／487 的差距是已知缺口；此門檻以最新驗收值為準，更新須附證據。 | [live-coverage](../tests/w11/live-coverage.test.cjs) InterT62_按需單檔逐筆覆蓋與原站節點一致（現行 release resolver＋fixture client，逐筆核對 618 fixture、名稱 494／描述 487）；[build-tooltip](../tests/w11/build-tooltip.test.cjs) InterT70（整包 fixture）；[release-dataset](../tests/w16/release-dataset.test.cjs) InterT80_真實618筆定位與既有模型一致（逐筆匹配與最多五個候選明細）；[dom-integration](../tests/w11/dom-integration.test.cjs) 原生 InterT10／RC-6 | `extension/adapters.js:scan`、`extension/provider.js:resolve`、`extension/content.js:translateApproved` |
| CF-5 | 支援頁面 | 分別使網站 Talent Tree Patch 版本、路徑或資料四欄 identity（`schemaVersion`、`gameVersion`、`sourceCommit`、`textBatch`）不符，並測試同英文名多筆 | 頁面級版本、路徑或資料 identity 不符時停用整頁翻譯並還原；項目級同名同描述歧義只令該項保留原文、不報錯，其他有效結果逐筆不變。 | 不符情境翻譯筆數為 0；逐筆比較其他正確翻譯，變動筆數為 0。 | [tooltip-race](../tests/w11/tooltip-race.test.cjs) InterT60（頁級停止並還原）；[dom-controller](../tests/w11/dom-controller.test.cjs) UnitT10_patch切換與模糊狀態還原原文、UnitT20_快照四欄任一變更皆還原且停止（舊 snapshot harness）；現行路由／版本延遲套用由 UnitT50、UnitT70 檢查；[release-client](../tests/w10/release-client.test.cjs) UnitT90_已簽明細各身分欄位不符時拒絕（逐欄重簽後仍只拒絕該筆明細）；[release-dataset](../tests/w16/release-dataset.test.cjs) UnitT25_同名同描述歧義只影響該項；[dom-controller](../tests/w11/dom-controller.test.cjs) UnitT36_重新啟用仍拒絕不同資料身分／RC-7 | `extension/provider.js:verifySourceSnapshot`、`extension/provider.js:identify`、`extension/provider.js:sourceRoute` |
| CF-6 | `/abilities`、`/build-editor` 提示框 | 量測原站目標出現至繁中及按需讀取 | 同分頁原站可翻譯目標首次出現到繁中 ≤5 秒；缺少精確出現取樣時可用缺席至繁中的間隔作保守上界。 | 真站 `/abilities` ≤0.681 秒、`/build-editor` ≤1.532 秒；受控回放初始 5 請求、首個技能提示框 1 明細。技能候選超過 5 筆不讀明細；武器候選路徑超過 2 條不讀明細；祝福以 21 筆同名選項作測試樣本，清單不預讀明細，選取後只讀該單檔；同屏解析並行上限 4。 | [release-dataset](../tests/w16/release-dataset.test.cjs) UnitT10_技能只讀候選明細並精確比對、UnitT30_技能候選超過上限不讀明細、UnitT95_二十一同名祝福僅讀所選明細、UnitT96_武器候選超過兩路徑不讀明細；[dom-controller](../tests/w11/dom-controller.test.cjs) UnitT85_同屏能力卡獨立完成且最多四筆讀取；[mv3-integration](../tests/w11/mv3-integration.test.cjs) 原生 InterT10（功能驗證，不是時間驗證）／RC-8a、RC-8b | 舊版無對應按需讀取基準 |

## 實機檢查表

冷載入前置＝在 `chrome://extensions` 找到本擴充功能，於「Inspect views: service worker」開啟檢查視窗；到 Application → Storage → Clear site data，勾選 IndexedDB、Cache Storage、Local Storage、Session Storage，保留 Unregister service workers 未勾選（不要移除擴充功能）。再到 Application → IndexedDB 確認 `darktide-w10-source-data-snapshots-v1` 資料庫為空或不存在；此通用前置不重新整理頁面。此保留 `-v1` 的資料庫名稱由原生測試確認為 IndexedDB 版本 2，含 `releaseManifests`、`releaseFiles` stores。暖載入＝同一頁再次重新整理且不清除資料。

以下步驟供後續真站補驗；本次可沿用的證據及未覆蓋範圍見下方「本次驗收證據」。

資料請求由擴充功能 service worker（`extension/shared/service-worker.js`）發出；因此請求阻斷、Slow 3G 節流與 Network 記錄都在該 service worker 檢查視窗的 Network 面板設定與觀察（需要時使用 Request blocking、Throttling）。冷測在 Network 勾選 `Disable cache`，暖測取消勾選；冷測依序完成清除資料、確認 IndexedDB、設定 `Disable cache` 與開始 Network 記錄、確認設定與記錄生效，最後才重新整理頁面。頁面自己的 DevTools 只用來看畫面、面板狀態與時間。

- RC-1（CF-1）：`/abilities`、`/abilities/<技能>`、`/build-editor`、`/weapon-blessing-traits`；啟用後檢查面板資訊，逐一記錄顯示翻譯的欄位／位置並比對面板辨識處數（一張卡片或提示框的名稱及多段描述仍算 1）；另記被改動文字節點總數作診斷，不作驗收數字。檢查卡片、詳情、提示框及支援祝福閱讀器的路徑；資訊與標籤位置符合 CF-1，診斷在 console。
- RC-2（CF-2）：`/abilities`；記錄原文，啟用繁體後切回原文；逐字還原且不需重新整理。
- RC-3a（CF-2）載入失敗後重試：`/abilities`；先各自執行冷載入前置。在 service worker 檢查視窗的 Network 面板啟用 Request blocking，阻斷 `https://darktide.tw-syuan.com/*`，並開始 Network 記錄、確認阻斷生效；最後才重新整理頁面觸發受控冷載入。在 service worker 視窗確認請求已被阻斷（Network 出現 blocked），並等面板顯示載入失敗（狀態列出現失敗原因、頁面保持原文）。解除阻斷，不重新整理，在頁面按「啟用繁體」。預期：技能名稱變為繁體且面板辨識處數 > 0。頁面自己的 DevTools 只用來看畫面、面板狀態與時間。
- RC-3b（CF-2）載入中切回原文：`/abilities`；先各自執行冷載入前置。在 service worker 檢查視窗的 Network 面板設定 Slow 3G 或對 `https://darktide.tw-syuan.com/*` 加延遲，並開始 Network 記錄、確認節流／延遲生效；最後才重新整理頁面觸發受控冷載入。在 service worker 視窗確認請求已被延遲（Network 出現 pending），再於頁面面板顯示載入中狀態（如「正在確認本機資料…」）時切到原文，等請求完成。預期：頁面維持原文、面板仍為原文狀態，不自動變成繁體。頁面自己的 DevTools 只用來看畫面、面板狀態與時間。
- RC-4 沿用既有文件編號，本表不重編；其後 RC-5 至 RC-8 編號維持不變。
- RC-5（CF-3）：`/abilities`、`/build-editor`；啟用後以 SPA 換頁、開關提示框，觀察網站更新後切回原文；新內容被處理，最新原文保留且無殘留翻譯或閃爍。
- RC-6（CF-4）：`/abilities`、`/abilities/<技能>`、`/build-editor`；逐項檢查技能卡、詳情和天賦提示框，按候選分別記錄名稱與描述的翻譯筆數；真實結構正確呈現，數量依 CF-4 比對並記錄缺口。
- RC-7（CF-5）版本不符（可實機）：`/build-editor`；先啟用繁體，將網站 `Talent Tree Patch` 選單切換至依資料版本判定的不符合選項（例如 `Sister Novitiate Class [FUTURE UPDATE]` 或 `Depths of the Damned [LIVE]`），再懸停天賦節點開啟提示框；確認提示框保留原文，且頁面 console 無報錯。實機只測此網站版本不符；路徑不符、資料四欄 identity（`schemaVersion`、`gameVersion`、`sourceCommit`、`textBatch`）不符及同英文名多筆由自動測試承擔，由 CF-5 所列自動測試檢查。
- RC-8a（CF-6）：`/abilities`；以同分頁同次 DOM／頁內時鐘記錄原站可翻譯目標首次出現與繁中出現時間，差值 ≤5 秒。無精確出現取樣時，以最後缺席到繁中出現的時間作保守上界。
- RC-8b（CF-6）：`/build-editor`；懸停單一天賦節點，以相同方式記錄原站提示框出現到繁中 ≤5 秒；無精確出現取樣時用缺席到繁中作保守上界。

可選補量：在 service worker DevTools Network 篩選 `darktide.tw-syuan.com`，每輪開始前 Clear 清空請求列表，讀底部摘要列 `transferred` 而非 `Resources`。冷測依前述清除資料、確認 IndexedDB、勾選 Disable cache；暖測保留資料並取消 Disable cache。記錄提示框前後累積值與差額，並分別標記冷暖與快取設定。本次未取得這些量測，不能推論無閃爍。

build-tooltip 的 InterT10、InterT15、InterT20、InterT35 使用 page() 的 legacyFixture 協定，覆蓋 UI 與受控驗證，不能獨立代表 v2 Worker。現行 MV3 InterT10 只覆蓋正常載入與切回功能；dom-controller UnitT30_關閉後舊讀取不得提交證明在途停用後最終為停用。實際按鈕在途切回仍須 RC-3b 真站補驗。

## 本次驗收證據

- 相同 production 程式的 PR #26 exact head `29776f0c12ee1c58104ef5715250da7bdb4440c7` 已合入 main `08106d2f63807c181b2f7694c2614a1a7b53c857`。沿用 [SYP-805 #14208](https://syuantsai.atlassian.net/browse/SYP-805?focusedCommentId=14208)、[結案 #14219](https://syuantsai.atlassian.net/browse/SYP-805?focusedCommentId=14219) 與 [獨立複驗 #14216](https://syuantsai.atlassian.net/browse/SYP-805?focusedCommentId=14216)：兩頁各單一面板、切原文及恢復繁中，遊戲版本 1.13.4；同次頁內 DOM 時鐘以缺席至繁中作保守上界，分別 ≤0.681／≤1.532 秒，並非整頁導航計時。
- [#14219](https://syuantsai.atlassian.net/browse/SYP-805?focusedCommentId=14219) 同版正式資料受控回放 618 筆，名稱 494、描述 487；初始 5 個 fixture 請求、首個技能提示框讀 1 個明細。這是 #14219 那次受控回放數，不是 `npm run test:source-data` 對固定請求數 5 的斷言；release-dataset.test.cjs UnitT10_技能只讀候選明細並精確比對是固定單筆案例。這些回放數不是正式真站流量；真人只驗兩頁樣本，未逐筆驗完整 618 或能力詳情。技能候選超過 5 筆不讀明細（release-dataset.test.cjs UnitT30_技能候選超過上限不讀明細）、武器候選路徑超過 2 條不讀明細（release-dataset.test.cjs UnitT96_武器候選超過兩路徑不讀明細）；祝福以 21 筆同名選項作測試樣本，清單不預讀明細，選取後讀所選祝福單檔並初始化所需武器索引（release-dataset.test.cjs UnitT95_二十一同名祝福僅讀所選明細）。同屏解析並行上限 4 由 dom-controller.test.cjs UnitT85_同屏能力卡獨立完成且最多四筆讀取檢查，非真站流量數。
- 尚未取得四路徑逐欄、能力詳情、reader 與 console 真站核對；封鎖／節流真站重試、完整 SPA 動線及無閃爍亦未證明，依 RC-1、RC-3a、RC-3b、RC-5、RC-6、RC-7 補驗。RC-7 真站僅 Live 正常已有證據，錯版及 console 尚待驗。DevTools transferred、冷暖分類與快取開關數字本次依使用者決定豁免，沒有 KB 數據。

## 已知缺口與補回排程

依 SYP-810 留言 13865，R1～R5 另開工單補回，合併時才把該組加進本文件並綁定測試。RC-4 為沿用既有文件編號，本次不重編。

## 變更紀錄

- 2026-12-04：建立文件，來源 SYP-810。
- 2026-12-05：綁定現行檢查與 SYP-805 同版驗收證據；保留未覆蓋的真站補驗。
- 2026-12-05：fix3 精確化測試名稱、證據層級與 RC-8 測量範圍；InterT10 逐段核對兩段中文。
