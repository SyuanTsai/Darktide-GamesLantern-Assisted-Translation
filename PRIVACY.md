# Darktide GamesLantern 繁中助手｜隱私政策

政策初版生效日：2026 年 10 月 28 日。本修訂適用於採用按需讀取的擴充功能版本。

這個獨立社群外掛只在 `darktide.gameslantern.com` 的指定技能、祝福、武器與 build-editor 路徑提供可切回原文的繁體中文顯示。它與 GamesLantern、Fatshark 及 Games Workshop 無官方關係，也不表示已獲官方背書。

## 頁面資料如何處理

在支援的頁面中，外掛會於瀏覽器本機讀取目前頁面路徑，以及比對原生遊戲項目所需的可見名稱、描述、連結、選取的 patch 標籤和武器圖示資訊。這些內容用於核對本機資料中的精確對應項目；找不到唯一且已驗證的對應時，外掛保留原文。表單、可編輯欄位、build/guide prose 和任意使用者輸入不作為翻譯來源。

外掛在瀏覽器內處理 GamesLantern 頁面路徑與原生欄位。外掛下載的是公開資料檔案，取得明細的網址可能反映用於比對的遊戲項目。外掛不會把 GamesLantern 頁面路徑、欄位原文或使用者輸入附在請求的查詢參數或內文。停用或切回原文會依頁面控制器還原原生文字。

## 網路連線

外掛從固定 HTTPS 資料站 `https://darktide.tw-syuan.com` 讀取公開 JSON。檢查更新時，外掛從 `/version.json` 選擇遊戲版本對應的資料發行版，驗證該版 `/data/<rev>/manifest.json` 的 SHA-256，並在同一頁使用固定的資料修訂。外掛讀取所需的技能、祝福或武器索引、術語，以及 manifest 有列出的術語規則。需要明細時，外掛只讀取該修訂 manifest 已宣告的個別技能、祝福或武器系列 JSON。可用且通過驗證的檔案會從快取重用。網路請求使用 GET，沒有請求內文，略過登入憑證（`credentials: omit`）並拒絕重新導向。外掛核對來源與回應格式，並核對資料檔案在 manifest 上記錄的大小與 SHA-256。下載內容供本機比對及顯示。

GamesLantern 頁面本身仍由瀏覽器直接載入，並可能依該網站自己的設計請求圖片或其他資源；這些網站連線不由外掛資料載入器管理。資料站會收到一般 HTTP 連線中繼資料，例如 IP 位址、時間、瀏覽器請求標頭與所請求的公開 URL。GamesLantern 也可能依使用者直接瀏覽網站的方式收到該網站自己的連線資訊。各站的伺服器記錄與保存方式依各站政策處理。

## 本機儲存與保留

外掛的 IndexedDB 第 2 版儲存已驗證的公開發行版 manifest、按資料修訂和檔案路徑索引的快取、目前採用的修訂，以及更新與重試狀態。升級至第 2 版時會移除舊版整包快照的儲存區。啟用新修訂時，外掛會清除目前各資料類別及遊戲版本都已不再使用的修訂檔案。離線時，外掛可以重用本機仍有且通過驗證的檔案。頁面文字和使用者輸入不寫入 IndexedDB。啟用或停用的狀態保存在目前頁面的記憶體。外掛不使用 Chrome Sync、Chrome local storage 或網站帳號保存這些資料。

瀏覽器會管理擴充功能 IndexedDB 的可用空間及生命週期。使用者可在頁面控制列切回原文或停用，也可在 Chrome 擴充功能管理頁停用或移除外掛。移除後的本機資料清理由瀏覽器管理。

## 分享、追蹤與聯絡

外掛沒有廣告、行為分析 SDK、使用者帳號、表單提交或頁面內容上傳功能，也不販售或分享外掛取得的頁面內容。這項說明不涵蓋使用者直接瀏覽 GamesLantern 時該網站自己的資料處理。

隱私問題可透過外掛正式發布頁提供的開發者聯絡方式提出。

---

# Privacy Policy — English

Original policy effective date: October 28, 2026. This revision applies to extension versions that read public data on demand.

Darktide GamesLantern Traditional Chinese Assistant is an independent community extension. It provides reversible Traditional Chinese display on specified skill, blessing, weapon, and build-editor routes on `darktide.gameslantern.com`. It is not affiliated with or endorsed by GamesLantern, Fatshark, or Games Workshop.

## Page data processed on your device

On supported pages, the extension reads the current page path and the visible native fields needed to identify a game item, such as its name, description, link, selected patch label, and weapon image metadata. It uses these values locally to find an exact match in the verified data. If there is no unique verified match, the original text remains. Forms, editable fields, build or guide prose, and arbitrary user input are not translation sources.

The extension handles the GamesLantern page path and native fields in the browser. It downloads public data files, and a detail-file URL may reflect the game item being matched. The extension does not attach the GamesLantern page path, raw field text, or user input to request query parameters or bodies. Disabling the extension or switching back to the original text restores the native text through the page controls.

## Network requests

The extension reads public JSON from the fixed HTTPS data site `https://darktide.tw-syuan.com`. To check for updates, it reads `/version.json` to select the data release for the game version. It checks that release's `/data/<rev>/manifest.json` against its SHA-256 and uses a fixed data revision within the page. It reads the needed skills, blessings, or weapons index and the terms file, plus the term-rules file when the manifest lists it. It reads individual skill, blessing, or weapon-family JSON only as needed and only if the manifest for that revision lists the file. It reuses cached files that are available and pass verification. Network requests use GET with no request body, omit credentials (`credentials: omit`), and reject redirects. The extension checks the origin and response format, and verifies each data file against the size and SHA-256 recorded in the manifest. It uses the files for local matching and display.

The browser loads GamesLantern pages directly. That site may request images or other resources according to its own design; those requests are not made by the extension's data loader. The data site receives ordinary HTTP connection metadata such as an IP address, request time, browser headers, and the public URL requested. GamesLantern may receive its own connection information when a user visits its site directly. Each site controls its own server logs and retention under its policies.

## Local storage and retention

The extension's IndexedDB version 2 stores verified public release manifests, files cached by data revision and path, the currently active revisions, and update and retry state. The upgrade to version 2 removes the old full-snapshot stores. When activating a new revision, the extension removes cached files whose revisions are no longer active for any data category and game version. Offline, it can reuse files still available locally that pass verification. The extension does not write page text or user input to IndexedDB. The enabled or disabled state stays in memory for the current page. It does not use Chrome Sync, Chrome local storage, or a website account to store these data.

The browser manages the storage quota and lifecycle for extension IndexedDB. Users can restore the original text or disable the extension using the page controls, or disable or remove it in Chrome's extension manager. The browser manages local-data cleanup after removal.

## Sharing, tracking, and contact

The extension has no advertising, behavioral analytics SDK, user account, form submission, or page-content upload feature. It does not sell or share page content processed by the extension. This statement does not cover the site's own data practices when a user browses GamesLantern directly.

Privacy questions may be sent through the developer contact method shown on the extension's official distribution page.
