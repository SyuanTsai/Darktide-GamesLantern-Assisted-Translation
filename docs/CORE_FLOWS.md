# 核心流程文件草稿

本表用於防止新架構只以自己的測試驗收，而未以舊版 0.2.30 為基準造成流程退化。基準為舊版 0.2.30（本機 main b18f5ee）及新架構（origin/main）；下表是驗收要求，並非宣稱目前全部達標。

每個 PR 合併前核對本表：自動測試欄的「待綁定」表示尚須綁定可重複執行的測試；實機項目用於驗證真實網站與載入時序。資料取得、快取與更新依 [DarkTide-Web 資料發布契約](contracts/w02-dev-conformance.md)、[資料載入說明](SOURCE_DATA_LOADER.md)及 [W02 契約快照](../content/contracts/w02/)；SYP-805 的按需讀取目標是先讀索引、用到哪一筆才讀哪一筆。

## 核心流程

| 編號 | 頁面 | 操作 | 應看到的結果 | 可量數字（下限或上限） | 驗證方式（自動測試／實機檢查表項目編號） | 舊版 0.2.30 基準出處（檔:函式） |
|---|---|---|---|---|---|---|
| CF-1 | 擴充功能控制面板及支援頁面 | 啟用翻譯，檢查資訊列和頁面內容 | 只有控制面板資訊列顯示擴充功能版本、遊戲版本（例如 1.13.4）、本頁已辨識處數及保留英文的具體原因；不得以可見文字顯示來源 commit、textBatch、來源連結或「未實測／未驗證來源」提示；名稱、描述、提示框、卡片及祝福閱讀器內不得有版本或來源標籤；診斷寫入 console。 | 辨識處數＝成功套用的欄位／位置數（舊版 `extension/adapters.js` 各 apply 成功欄位回傳 1，`content.js` refresh 加總）。面板數字須等於頁面上實際被替換的欄位／位置數：以顯示翻譯的欄位／位置為單位，一個欄位含多段文字節點仍算 1。另量被改動的文字節點總數作診斷，不作驗收數字，且與辨識處數無換算關係。 | 自動測試：待綁定／RC-1 | `extension/content.js:refresh`、`extension/adapters.js:apply` |
| CF-2 | 支援頁面 | 啟用繁體，再切回原文；載入失敗後重試及載入期間切換 | 切回後與網站原文逐字相同；任何狀態均可不重新整理恢復，載入失敗後再按「啟用繁體」可重試，載入期間切換亦以最後選擇為準。 | 還原後仍被擴充功能改動的節點數為 0；逐一比對替換紀錄與網站原文。 | 自動測試：待綁定／RC-2、RC-3a、RC-3b | `extension/content.js:refresh`、`extension/content.js:finish` |
| CF-3 | 支援頁面、提示框 | 啟用後 SPA 換頁、開關提示框及讓網站更新內容，再還原 | 新出現的內容會被處理；還原精確回到網站最新原文，不覆蓋網站更新過的內容。 | 還原後擴充功能留下的中文節點數為 0；依替換紀錄與網站最新原文逐節點比對，排除網站原有中文。 | 自動測試：待綁定／RC-5 | `extension/content.js:refresh`、`extension/content.js:finish` |
| CF-4 | `/abilities`、技能詳情、build 編輯器 | 檢查技能卡、詳情與天賦提示框 | 可辨識的名稱及描述顯示繁體中文，並涵蓋技能卡、詳情及提示框。 | 618 筆候選中，名稱翻譯至少 494 筆、描述至少 487 筆；來源 SYP-804 留言 13861 的 astra review，舊版基準 618。舊版 618 與新版 494／487 的差距是已知缺口，並非已達標；以最新驗收值為準，更新須附證據。 | 自動測試：待綁定／RC-6 | `extension/adapters.js:scan`、`extension/provider.js:resolve`、`extension/content.js:translateApproved` |
| CF-5 | 支援頁面 | 分別使遊戲版本、路徑、patch、資料四欄 identity 與頁面不符，並測試同英文名多筆 | 不符或無法唯一辨識時保留原文、不報錯；其他原本正確的翻譯逐筆不變。 | 不符情境翻譯筆數為 0；逐筆比較其他正確翻譯，變動筆數為 0。 | 自動測試：待綁定（其餘不符情境需另行準備測試套件）／RC-7（僅遊戲版本不符可實機） | `extension/provider.js:verifySourceSnapshot`、`extension/provider.js:identify`、`extension/provider.js:sourceRoute` |
| CF-6 | `/abilities`、build 編輯器提示框 | 首次按啟用並開啟單一提示框，量測資料就緒與讀取量 | 驗證第一次按下啟用到可翻譯的時間，以及翻譯一個提示框所需讀取的資料量；按需讀取目標見 SYP-805。 | 待 SYP-805 驗收後填：資料就緒時間 ___；傳輸量上限 ___ KB。冷／暖快取各量一次。分別記錄「按下啟用繁體→第一個技能名稱變為繁體」及「重新整理→第一個技能名稱變為繁體」的時間；若按下啟用前資料已就緒，標記「就緒早於點擊」，該樣本不作冷載入耗時，並以後一指標記錄資料就緒時間。以頁面 DevTools Performance／console 時間戳記記錄。讀取量＝從重新整理前開始的 service worker Network 記錄中，加總至開啟該提示框後翻譯完成為止，所有對資料發布網域（`https://darktide.tw-syuan.com`）的請求：`/source-data/current.json`、`/version.json`、`/data/<rev>/manifest.json`、`/data/<rev>/domains/skills-index.json`、`/data/<rev>/domains/skills/*.json`、`/data/<rev>/domains/weapons-index.json`、`/data/<rev>/domains/weapons/*.json`，以及 `/source-data/<gameVersion>/<category>.manifest.json`、404 時的 `<category>.json` 與 raw-byte 分片 `.part-*.bin`，單位 KB；分列記錄「總傳輸量」（含點擊前自動預載的全部資料）與「開啟提示框後的新增傳輸量」。 | 自動測試：待綁定／RC-8 | 舊版無對應按需讀取基準 |

## 實機檢查表

冷載入前置＝在 `chrome://extensions` 找到本擴充功能，於「Inspect views: service worker」開啟檢查視窗；到 Application → Storage → Clear site data，勾選 IndexedDB、Cache Storage、Local Storage、Session Storage，保留 Unregister service workers 未勾選（不要移除擴充功能）。再到 Application → IndexedDB 確認 `darktide-w10-source-data-snapshots-v1` 資料庫為空或不存在；此通用前置不重新整理頁面。暖載入＝同一頁再次重新整理且不清除資料。

每個 PR 合併前在使用者 Chrome 執行一次；以下為待執行項目，未宣稱已實測。

資料請求由擴充功能 service worker（`extension/shared/service-worker.js`）發出；因此請求阻斷、Slow 3G 節流與 Network 記錄都在該 service worker 檢查視窗的 Network 面板設定與觀察（需要時勾選 Disable cache，並使用 Request blocking、Throttling）。頁面自己的 DevTools 只用來看畫面、面板狀態與時間。

- RC-1（CF-1）：`/abilities`；啟用後檢查面板資訊，逐一記錄顯示翻譯的欄位／位置並比對面板辨識處數（一個欄位含多段文字節點仍算 1）；另記被改動文字節點總數作診斷，不作驗收數字。檢查卡片、詳情、提示框及支援祝福閱讀器的路徑；資訊與標籤位置符合 CF-1，診斷在 console。
- RC-2（CF-2）：`/abilities`；記錄原文，啟用繁體後切回原文；逐字還原且不需重新整理。
- RC-3a（CF-2）載入失敗後重試：`/abilities`；先各自執行冷載入前置。在 service worker 檢查視窗的 Network 面板啟用 Request blocking，阻斷 `https://darktide.tw-syuan.com/*`，並開始 Network 記錄、確認阻斷生效；最後才重新整理頁面觸發受控冷載入。在 service worker 視窗確認請求已被阻斷（Network 出現 blocked），並等面板顯示載入失敗（狀態列出現失敗原因、頁面保持原文）。解除阻斷，不重新整理，在頁面按「啟用繁體」。預期：技能名稱變為繁體且面板辨識處數 > 0。頁面自己的 DevTools 只用來看畫面、面板狀態與時間。
- RC-3b（CF-2）載入中切回原文：先各自執行冷載入前置。在 service worker 檢查視窗的 Network 面板設定 Slow 3G 或對 `https://darktide.tw-syuan.com/*` 加延遲，並開始 Network 記錄、確認節流／延遲生效；最後才重新整理頁面觸發受控冷載入。在 service worker 視窗確認請求已被延遲（Network 出現 pending），再於頁面面板顯示「資料載入中」時切到原文，等請求完成。預期：頁面維持原文、面板仍為原文狀態，不自動變成繁體。頁面自己的 DevTools 只用來看畫面、面板狀態與時間。
- RC-5（CF-3）：`/abilities`、`/build-editor`；啟用後以 SPA 換頁、開關提示框，觀察網站更新後切回原文；新內容被處理，最新原文保留且無殘留翻譯或閃爍。
- RC-6（CF-4）：`/abilities`、`/abilities/<技能>`、`/build-editor`；逐項檢查技能卡、詳情和天賦提示框，按候選分別記錄名稱與描述的翻譯筆數；真實結構正確呈現，數量依 CF-4 比對並記錄缺口。
- RC-7（CF-5）版本不符（可實機）；其餘不符情境由自動測試承擔：`/abilities`；使用者 Chrome 可操作的自然情境檢查，例如手動切換網站遊戲版本選單至非資料版本，預期保留原文且不報錯。除遊戲版本外，路徑、patch、資料三欄 identity 的不符情境及同英文名多筆情境，需另行準備測試套件（自動測試或離線 fixture），不屬使用者 Chrome 操作；驗證方式：自動測試待綁定。
- RC-8（CF-6）：`/abilities`、`/build-editor`；冷／暖快取各量一次。冷測試先各自執行冷載入前置，確認 IndexedDB 資料庫為空或不存在；接著在 service worker 檢查視窗的 Network 面板只設定節流（例如 Fast 3G）或不加限制，開始 Network 記錄並確認節流／記錄已生效；最後才重新整理 gameslantern 頁面觸發冷載入。暖測試不清除資料，同樣從重新整理前開始 Network 記錄。分別記錄「重新整理→第一個技能名稱變為繁體」及「按下啟用繁體→第一個技能名稱變為繁體」兩個時間起點；若按下啟用前資料已就緒，標記「就緒早於點擊」，該樣本不作冷載入耗時，並以前一指標記錄資料就緒時間。於 service worker 檢查視窗 Network 面板持續記錄至該提示框翻譯完成，並加總所有對資料發布網域（`https://darktide.tw-syuan.com`）的請求：`/source-data/current.json`、`/version.json`、`/data/<rev>/manifest.json`、`/data/<rev>/domains/skills-index.json`、`/data/<rev>/domains/skills/*.json`、`/data/<rev>/domains/weapons-index.json`、`/data/<rev>/domains/weapons/*.json`，以及 `/source-data/<gameVersion>/<category>.manifest.json`、404 時的 `<category>.json` 與 raw-byte 分片 `.part-*.bin`，單位 KB。總傳輸量從重新整理前的記錄起點計算，納入頁面載入後、按啟用前自動預載的全部資料請求；另分列「開啟提示框後的新增傳輸量」。頁面自己的 DevTools 只用來看畫面、面板狀態與時間。上限待 SYP-805 驗收後填。

## 已知缺口與補回排程

依 SYP-810 留言 13865，R1～R5 另開工單補回，合併時才把該組加進本文件並綁定測試。

## 變更紀錄

- 2026-12-04：建立草稿，來源 SYP-810。
