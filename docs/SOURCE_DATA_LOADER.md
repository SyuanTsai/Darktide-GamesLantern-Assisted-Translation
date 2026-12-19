# Source-Data 載入器

載入器固定讀取 `https://darktide.tw-syuan.com/source-data/current.json` 來選擇遊戲版本。正式建置使用這個來源，dev 建置使用固定的 preview origin。遊戲版本支援兩到四段數字。

- 技能與武器共用同一份 Web 發布 manifest。讀取 `/version.json` 選出同遊戲版本的發布資訊，核對 `/data/<rev>/manifest.json` 的 SHA-256、schema `3.1.0`、遊戲版本及重算的 revision。
- 技能下載 `domains/skills-index.json` 與 `domains/skills/*.json`，核對大小、SHA-256、索引與分檔清單、技能 id 與分檔頂層欄位，再依索引順序重組。
- manifest 的 `/data/` row 帶 `partBytes` 時，該檔不以邏輯路徑發布，而是發布 `<path 去掉 .json>.part-NNNN.bin`（`application/octet-stream`）。片數為 `ceil(sizeBytes / partBytes)`，每片 `partBytes`、最後一片為餘數。載入器取回全部分片後串接，再以 row 的 `sizeBytes` 與 `sha256` 驗證邏輯檔並解析；單片缺失、長度或雜湊不符的錯誤碼與整檔相同。`partBytes` 必須為正整數、小於 `sizeBytes`、不超過 20 MiB，且片數不超過 512。
- 武器下載 `domains/weapons-index.json`。索引版本為 `1.0.0` 時，驗證 `domains/weapons/*.json` 的大小、SHA-256、系列路徑與型號及 mark 的完整對應。依索引順序重組為緊湊的 Source-Data JSON 沿用既有快照格式。每一類最多同時下載 8 個明細檔。
- 祝福、術語及舊武器索引對應的原始資料，讀取 `/source-data/<gameVersion>/<category>.manifest.json`。只有這個原始傳輸 manifest 回傳 404 時才讀取同目錄的 `<category>.json`。HTTP、redirect、MIME、格式、長度或雜湊不符時拒絕整組。

契約依 DarkTide-Source-Data main `0d56c90`（WP2b 合併後） 的六份 schema 手寫驗證，包含必填、額外欄位、條件規則及巢狀 values。另檢查四欄識別（schemaVersion、gameVersion、sourceCommit、textBatch）、分類、current.path／versions、唯一 id 與分類前綴；拒絕可執行內容、危險鍵、BOM 與無效 UTF-8。任一檔案不符即拒絕整組。選填的 `retainedFrom` 經驗證後接受，但不顯示，也不影響比對或覆寫。null 文字原樣保留，沒有 approval／review 條件。

所有 fetch 使用 `cache: 'no-cache'`、CORS、省略 credentials、拒絕 redirect，並檢查最終 URL。JSON 使用 `application/json`（charset 若指定須為 UTF-8）。`/source-data/` 分片使用 `application/octet-stream`，其 manifest 驗證欄位、版本、分類、序號、連續 offset、大小及由分類和序號推導的同目錄檔名。`single` 下載一個不超過 20 MiB 的 JSON。`raw-byte-shards` 的分片大小取自 manifest 第一片：非最後一片都必須等於這個大小，最後一片為 1 至該大小，片數必須為 `ceil(totalBytes / 分片大小)` 且至少 2 片。分片大小上限 20 MiB，因此 Web 目前的 512 KiB 分片與先前的 20 MiB 分片都可讀取。分片最多同時下載 8 片，驗證每片實際大小與 SHA-256，串接後驗證總大小與總 SHA-256，再以原始 bytes 交給既有驗證流程。雜湊用於驗證同一來源發布的檔案是否一致。

`current.json`、`version.json` 和 `/source-data/` manifest 各上限 64 KiB，Web manifest 上限 512 KiB，Web 武器索引與系列檔的個別上限為 16 MiB，其餘分類檔案與重組後每類上限為 32 MiB（33,554,432 bytes）。`downloadSnapshot` 的下載上限為 96 MiB，依實收的 `version.json`、manifest、索引、分片及其餘分類內容位元組計算。保留的快照上限為 64 MiB，包含 `current.json`、重組後的技能、武器與另外兩類。每完成一類就檢查保留大小，再開始下載下一類。`/source-data/` 每類與每個 `/data/` 分片檔最多 512 片（32 MiB 以 512 KiB 分片為 64 片）。`fetchCurrent` 逾時 30 秒，`downloadSnapshot` 上限 90 秒，兩者均支援取消。1.13.4 正式武器重組結果為 26,597,253 bytes，約佔單類上限的 79%。

快照存於新 IndexedDB `darktide-w10-source-data-snapshots-v1` 的單一 `source-data` scope，以 gameVersion＋sourceCommit＋textBatch＋本機 raw bytes SHA-256 作鍵。摘要採固定分類順序與長度框定，只用於偵測本機損毀，沒有遠端 SHA 釘選。讀取時重新驗證 bytes、identity、digest；staging 與 generation／CAS 保護整組原子啟用。舊資料庫不讀寫也不刪除。

回退順序為 active → previous → 保留原文，沒有包內 baseline。成功後 6 小時再檢查；失敗依 5 分鐘、30 分鐘、2 小時、6 小時退避（之後維持 6 小時）。手動檢查可略過等待，同時要求合併。current 的四欄識別與有效 active 相同時只抓 current，不重抓分類。

worker 先以受保護訊息傳送 identity、整組 digest、currentBytes 與四檔大小；client 逐檔帶 identity 和 digest 取回 base64 raw bytes。每次取檔均比對目前快照鍵，切換或缺檔時放棄載入；收齊後重新驗證整組、identity 與 digest。單檔 32 MiB 編碼約 42.7 MiB，低於 64 MiB 訊息上限；整組位元組上限維持 64 MiB。一文件固定首次解析結果，手動檢查不熱換快照。

## 發布相容與回復

SYP-741 發布仍使用 Web manifest `3.1.0` 和沒有 schemaVersion 或 seriesId 的武器型號索引。外掛核對舊索引與每個型號的 manifest 路徑後，沿用 `/source-data/` 武器傳輸。SYP-742 發布的索引與系列明細若下載或驗證失敗，更新失敗並依既有快照順序回退。仍使用 SYP-741 loader 的外掛可繼續使用正式網站保留的原始武器傳輸。

若需回復網站，使用同一份 Source-Data 提交重新部署已驗證的上一版網站。舊修訂的雜湊 URL 在新版部署後可能回傳 404，應由重新部署恢復舊發布指標與資料。

## 顯示層（spec2）

`view-model.js`／`presentation.js` 直接投影快照的四份 `documents`，沒有中介領域 records 或 split 合併。正式與 dev 建置使用相同 runtime 清單及依賴順序；正式包不再寫入固定遊戲版本的 dataset pin。可信 identity 來自 spec1 client 已驗證的 `schemaVersion`、`gameVersion`、`sourceCommit`、`textBatch`，一文件固定首次快照。UI 顯示 `gameVersion／sourceCommit 前 7 碼／textBatch`，包含獨立祝福閱讀器的來源註記。

比對時，直接觀察的 `gameslanternId` 若符合 `aliases.gameslantern.ids`，優先於原文 fallback；同一強鍵對應多筆就不套用。沒有可觀察 id 時沿用技能英文名＋完整英文描述、祝福英文名＋描述＋等級，以及武器 route／title／鏡像 title／圖片的既有精確檢查。比對不到保留原文，不從 slug 推測內部 id。祝福的武器 context 必須同時提供 family 與 mark，並以 `values.weapons[]` 精確連到武器 id。

目前技能列表、技能詳細頁、build-editor tooltip 與武器詳細頁的既有 observation 都沒有可核實的 GamesLantern 內部 id；技能連結 path 和武器 route 可以觀察，但不能冒充 `ids`。因此強鍵暫時只用在明確提供 `gameslanternId` 的 observation／slot 介面與測試；現有頁面實際仍走上述 fallback。武器若提供 `aliases.gameslantern.path`，用其精確比對 route，仍同時要求英文 title（完整名稱或既有 mark＋名稱形狀）、鏡像 title 與圖片檢查；path 不單獨作強鍵，也不從內部 family／mark 推測英文型號。祝福頁維持獨立閱讀器，不聲稱已驗證該頁原生祝福或階級。沒有擴大權限或注入頁面 script。

名稱 `name.zh` 或描述 `official.zh` 為 null、空白，或含 `{`、`}`、`<`、`>` 時，該欄位不覆寫；其他安全欄位與詳細說明仍可顯示。`name.origin === 'glossary'` 的名稱與術語標籤加上「（非官方譯名）」。說明按「效果／條件／計算／補充／額外」排序，空白節隱藏。術語由 `terms.items[].values.refs[]` 反查，保留 id 與 `values.context`，同名不同 context 不混併，定義取 `explanation.effect`。

祝福閱讀器顯示 `official.zh` 原文、說明五節與「等級 × 數值」表，不產生舊的每級文案。表格依 `values.tiers[].tier` 及各級 params 顯示；unknown 一律為「原始碼未公開」。適用武器列出關聯的武器名稱與 mark。武器按 family 分組，可切換 mark，顯示名稱、官方描述、五節說明、`values.bars[]` 各 stat 的 min～max、`values.actions[]`，以及由 `values.blessings[]` 連到的祝福名稱。

`projectWeaponCurves(item)` 與 `projectWeaponAttackCombos(item)` 已接上 1.1.0 曲線與連段；1.0.0 回傳 null，unknown 曲線或連段顯示「無法取得」，空步驟連段及不可畫的曲線不顯示。DOM 只接受非空陣列：曲線形狀為 `[{label,inputUnit,outputUnit,knots:[{input,output}]}]`，保留「來源曲線節點：輸入 X，輸出 Y」文字；連段形狀為 `[{label,steps:[{label,kind}]}]`。null／空陣列完全隱藏區塊，不以 bars min/max 推算曲線。

勘誤只顯示 `locale === 'zh'`。數值勘誤顯示「官方 → 修正」；schema 1.3.0 的文字勘誤（`kind: 'text'`）修正的是文字敘述，只顯示 `corrected` 文字；帶 `verification: 'unverified'` 的文字勘誤與原始碼一致，但其中數值未經自動與擷取值比對，顯示時在修正文字後加上「（數值未經自動比對）」。選填的 `anchor` 指定 official 或 name、語系、精確文字及由 1 起算的出現次序；其語系必須等於該筆勘誤的 `locale`。定位在 `item[field][locale]` 中逐字搜尋、區分大小寫且不做正規化；允許重疊計數，每次找到後從該次起點的下一個字元繼續搜尋。可定位且中文欄位有顯示時，在文字中標示並附上修正內容；定位失敗或無法覆寫時，顯示於獨立「勘誤」區塊。所有資料以 `textContent`／文字節點輸出；切回原文、patch label 改變、四欄 identity 任一變更或原生 slot 身分變更時，保留既有還原及停止機制。

## 驗證與歷史測試

`npm run test:source-data` 以 `node --test --test-concurrency=1` 執行 W10／W11／W16 所有測試。顯示 fixture 由 `tests/helpers/source-data-display.cjs` 在記憶體產生，並通過完整 schema 契約驗證。DOM 單元測試不依賴瀏覽器；DOM／MV3／IndexedDB 整合測試只使用既有本機 Playwright 與 Chromium，缺少時標示 skip，不下載。瀏覽器測試以本機 fixture 回應／封鎖網路，不存取線上網站。

舊 W10 領域 helper、舊顯示 presentation 測試與 split fixture 已由新格式測試取代，直接相依的 W13 遠程武器測試也改驗證新 bars／actions。W01／W02 是獨立早期實驗與契約驗證流程，並非本顯示 runtime 或建置依賴；其中刻意使用的歷史版本號屬 fixture，不是選版 pin。全域文字掃描仍會找到 W02 固定 owner-snapshot 的 authoring 欄位名稱（含官方輸入摘要）；這是歷史契約驗證，不是顯示層的舊資料依賴，保留其原契約測試。

## Schema 版本相容性

接受 1.0.0、1.1.0、1.2.0 與 1.3.0，current 與四檔版本及其餘 identity 必須一致；其他版本拒絕並保留原文。1.0.0 不允許曲線、連段及 curveId；1.1.0 起要求這些欄位並驗證參照。1.2.0 起技能與祝福可帶 citations、valueSources、codeRefs 與 mechanics。1.3.0 的四份分類檔維持 1.2.0 形狀，勘誤可帶選填 `kind`（`numeric` 或 `text`）：`text` 勘誤的 `official` 與 `corrected` 不可為空，不要求 `valueRefs`，並可帶選填 `verification`（唯一允許值 `unverified`）；數值勘誤帶 `verification` 即拒絕；其餘勘誤仍要求至少一個 `valueRefs`。1.3.0 另外的實體檔不在四份分類檔中，載入器不讀取；Web manifest 中其他 kind 的 row 經路徑、大小與雜湊格式檢查後接受，但不下載。不認得的欄位仍嚴格拒絕，不能保證未來 schema 相容。

1.1.0 曲線及連段驗證依 Source-Data main `0d56c90` 的 schema 與範例：曲線包含 `stat`、`name`、`input`、`outputUnit` 和 `source`，而曲線 ID 不要求特定字串組成。每個 stat 的 curveId 與曲線一對一對應且 bar 相符。
