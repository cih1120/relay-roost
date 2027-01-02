# Changelog

## 3.0.0

從 2.2.0 升級有十二處要注意，先看這段。

### 升級前要知道

- 要 Claude Code 2.1.333 以上；更舊的版本載不起橫條與側邊面板。
- 題目要寫齊才收：`task question ask` 缺 `--subject`、`--situation`、每個選項的 `--consequence` 或 `--if-unanswered` 會被拒絕，並印出要補哪個。舊題目照常顯示。
- 出自你的決定要寫由誰去做：`task decision record` 的出處是擁有者時，`--item`、`--sequence`、`--no-work "<理由>"` 三選一，沒寫就不寫入。
- 離座時工作照跑：`owner offline` 現在等於 `owner away`，不再停止自動交棒。要連接班對話都停，加 `--no-handoff`。
- 總指揮不再自動換代：由 relay-roost 開的總指揮在原對話約 30 萬 tokens 時壓縮；「開下一任」按鈕與 `commander-next` 指令已移除，`/relay-roost:handoff` 照常可用。worker 的自動交棒不變。
- 開著 `ask-panel` 的人：選單缺標題、選項沒寫後果或含內部編號時不會開出來，會說要補什麼。
- Rex 分頁裡沒綁任務的對話，到門檻會自動開新分頁接手並關掉舊的；以前只寫說明。
- 大項名稱帶完整日期（2026-11-03 這種）、總指揮代數（「總指揮 v12」）或「交辦」「新要求」「出門前」會被拒絕；產品版號（v22、v0.7.0）與「1/10」「9-10」不受影響。
- 離座時快取保溫照常送（以前離線時不送續命）。
- 兩種新的拒絕：同版報告再送驗回 `DUPLICATE_REPORT`；同一工作與版本已有答覆的題目再問回 `QUESTION_ANSWERED`。
- watcher 閒置時可能停下不再重掛（`[watch] idle-stop`），即使還有回報在等你驗收。
- 單獨打 `away`／`back` 只在綁定任務的總指揮切換離座；別的對話要打「離座」「回座」。

「狀況」的證據連結改成一般的 `file://`；筆記放在 Obsidian 的人在 `config.json` 設 `"reportLinks": "obsidian"` 就維持原樣。

### 面板與專注帶

- 工作線分頁只留兩塊：等你處理的事，以及外派中的工作。停下來的 worker 會寫停了多久。
- 「等你處理」按 Enter 或點一下就印出整張題目；面板第二列寫出此處能按的鍵。
- 標題不再截斷，放不下就換行；等同一件事的工作合成一列。
- 綁定任務時，輸入框上方只有一行摘要：要回答、要驗收、要看一眼、在跑各幾件，點一下印「狀況」。
- 總指揮列新增「整理文件」「清舊線」兩顆按鈕；送出的話可以用 `commanderTexts` 換成你自己的。
- 任務面板現在也會顯示 5 小時額度提醒。
- 資料讀不到或更新失敗時留在畫面上並寫明，不再整個消失，也不再寫成「目前沒有」。
- 待辦分頁可以改成四段清單（要你出手／可以動了／推進中／在等），資料由你自己的核對工具提供（`evidenceTool`，預設沒有）。

### 問題、狀況與驗收

- 題目卡：現況、每個選項的後果、不回答會怎樣，面板、狀況與交接文件印同一張。`task question withdraw` 撤回不用再問的題。
- `task status` 第二行是一句總結；同一份證據的驗收只列一次，新版取代舊版，還在改的不列。
- `task report withdraw` 撤回還在改的報告；`--via merge` 把你核准的合併記成驗收；`--via proxy` 讓總指揮在你授權後代收純文字報告，紀錄寫明是代驗，你說「重開」就推翻。
- `task batch` 一次寫多筆紀錄，任何一筆失敗就全部不寫。
- `--source-ref` 直接引用你在對話裡打過的話當出處，不必重抄。
- 執行順序：`decision record --sequence` 記下你確認的順序，狀況分「已排」與「未排」。

### 離座與回座

- 在任何 Claude Code 分頁打「離座」／「回座」（或 `away`／`back`），或按面板上的按鈕，一個開關管所有任務。
- 離座時不開選單，題目先登記並附建議，一般回報合併成一批；回來先給一份狀況，你說「問我」才一題一題問。
- 離座不是授權：推送、部署、合併、改設定仍等你點頭。

### 總指揮與交棒

- 總指揮可以住在 Rex 分頁，worker 留在 herdr。
- 接手只要照 `takeover` 印的收據與接手卡做；收據多了帶過來幾題、幾項、幾個決定。自己有總指揮 skill 的人可以設 `commanderSkill`。
- `task handoff-doc` 印出交接要照抄的內容；`task status --handoff <檔>` 檢查交接文件是不是過期。
- 自動交棒修正：貼上送達的接手指令不再誤判沒收到；還有子代理在跑時先不換；額度快滿時先不開新對話。
- 新指令 `close-pane` 只關本任務已停下的分頁，不碰 worktree。
- 監看程式沒有東西在動就停，不再整夜重掛。
- 對話名稱由面板在這輪結束時自動改好，多數情況不必再打 `/rename`。

## 2.2.0

- 小項一定掛在大項底下：`task item add`／`run start --new-item` 沒帶 `--parent` 或 `--group-title`、或把小項移到根層，會被 `GROUP_REQUIRED` 拒絕並列出未結案大項與 `--group-title` 寫法；回答題目建立的小項放進該題所屬大項，否則放進唯一的「未分組」大項。新指令 `task item regroup` 一次性把舊的根層小項依工作線、開頭【…】標籤、未分組歸位（預設預覽，`--yes` 才寫）。
- 自動交棒門檻改為 `min(比例 × 視窗, cap)`，`cap` 預設 250k tokens；用量提示與交棒說明寫出門檻 tokens。中控台的 watcher（`watch.mjs`）不再算背景工作、不延後交棒，預設逾時改為 50 分鐘。
- 綁定任務的總指揮接手時不再把整張看板與封存清單貼出來：只自己讀，第一則回覆約 25 行內，先放要 `ownerName` 打的 `/rename`，再列等擁有者的事與在跑的工作線。沒綁任務的中控台照舊。
- 面板事實只看欄位、不從文字猜：新一輪讓位（`task item supersede`、`--continues`）把舊一輪等驗收的小項併入、記「已併入（未驗收）」，絕不算擁有者驗收；外派狀態只看 run 欄位與分頁是否還在（外派中／無分頁／查不到），`run launch` 拒絕沒帶 runner 的外派；過時判斷拿掉解析文字的類別，改「回頭日已過」；標題、工作線名照收全文，代號依筆記 README「## 名稱對照」顯示成「名稱（代號）」。
- 面板驗收：總指揮面板的待辦分頁選中大項時，擁有者可按「驗收」「退回」或「整輪驗收 N 項」（一筆交易、記 `via: panel`、驗收者存成 `ownerName`）；新 hook `hooks/panel-only.mjs` 擋下模型自己代按。`task item close` 讓完成條件都由總指揮驗的小項一道指令結案。
- 外派自動記錄：新 hook `hooks/dispatch-record.mjs`（預設關，`enable` 打開）在總指揮下 `TASK_ITEM=<小項> dispatch.sh … --result <檔>` 時記外派開始；讀任務時看到結果檔寫好且 `taskItem` 相符就自動交件給總指揮核對。需要會在結果檔寫入 `taskItem` 的外部 dispatch 工具。
- 交棒不再默默卡住：上一筆未確認的交棒，目的分頁已不在就自動作廢；自己就是接手者就直接確認；其他情況登記待決題。接手收據多一列「未確認交棒：N 筆」。
- 滾動交接：綁定任務的總指揮每次停下由 hook 寫 `handoff-rolling.md`，不經模型；內容含擁有者最後一句原話、最後 3 則對話與 `git status`（見 docs/configuration.md）。
- 面板總指揮列多「開下一任」按鈕；現任總指揮撞到 5 小時額度、重置後 3 分鐘到 2 小時內沒有再回話，面板自動開下一任（失敗隔 5 分鐘再試，最多 3 次）。
- 5 小時額度達 85% 時面板一行提示，開工、開分頁、外派啟動、開分身先擋，`--over-quota` 才放行。額度快照檔的位置要自己設（`RELAY_ROOST_RATE_LIMITS`、`WORKTREE_CONSOLE_RATE_LIMITS` 或 config 的 `rateLimitsFile`），沒有預設路徑，都沒設時不檢查。
- `task status`（含 `--line`）印固定的狀況範本，時間用本機時區；`task archive` 把已關的題目與舊事件移到 history/。
- 清理：舊輪次留 3 輪、沒狀態檔的任務 30 天沒動也清、垃圾桶批次 14 天後永久刪除（另需 `--approve --prune`）。

## 2.1.0

- 行為改變：只設 `RELAY_ROOST_HOME`、沒設 `RELAY_ROOST_LOG_DIR` 時，活動紀錄改放 `$RELAY_ROOST_HOME/log`（以前是 `~/.relay-roost`），一個變數就搬走 relay-roost 自己的全部狀態；要沿用原本的活動紀錄就另設 `RELAY_ROOST_LOG_DIR`。舊目錄提示在舊活動紀錄存在時一併列出這個變數。
- 開發者對真實 herdr 做檢查改走 `test/live-check.mjs`：沒有暫存沙盒就拒跑；`run` 拿不到 herdr、Orca 與 session 身分，只有 wrapper 自己的子指令能碰 herdr，而且只對這個沙盒開的分頁送鍵、收尾只關這些分頁。每個測試檔都必須先載入隔離設定。
- 以下新功能都照 relay-roost 的身分運作：新功能的資料（離線狀態、清理排程與清單）一律放在 relay-roost 的資料與活動紀錄目錄；給使用者的文字用 `ownerName`；離線開關指令叫 `owner`；驗收者 `--reviewer owner`（目前設定的名字也認得）。
- `console.mjs notify` 只把 worker 的回報存進任務收件匣，不再打字進總指揮分頁（總指揮開著選單時，回報曾落進選單的自由文字欄、蓋掉答案）；印出目前判定的總指揮，以及這個任務有沒有 watcher 在跑。
- 交棒後的 run 異常通知（執行中斷／執行狀態未確認）同樣改寫進任務收件匣，不再打進接手分頁。
- watcher 只在總指揮分頁停下（done／idle）時以 `[收件匣]` 轉交；總指揮在工作、開著選單或等授權時先留著，下一輪再看，不丟、照順序。
- 跑過 `console.mjs takeover` 的總指揮不必再載入 relay-roost:worktree-console skill：takeover 身分核對通過後把本分頁登記成中控台，面板自動出現（只認最新一代接手紀錄；worker 分頁、前任 resume 回舊分頁、Orca 不會拿到）。收據把只有使用者能做的列（`/rename`、`/reload-plugins`）另列「請 <ownerName> 做」，最後一行改為 `ok=N/M owner=K status=…`。
- `task item add` 沒帶 `--criterion` 也沒帶 `--group` 會被 `CRITERION_REQUIRED` 拒絕；新選項 `--group-title <大項>` 一個指令開大項＋第一個小項（`run start --new-item` 也可用）。沒掛大項時照樣新增，但提醒並列出未結案大項。
- 過時判斷集中在一套規則（空大項、待驗收已過期、寫著在等、自己做卻停著、下一步日期已過、排隊太久）：digest 只印一行 `[過時] … → task sweep`；新指令 `task sweep [--class]` 唯讀、逐項列出可照打的處置指令；接手收據多一列「過時項目」（排隊太久不算）。
- watcher 逾時時，執行分頁已不在或 agent 狀態連兩次逾時沒變的 run 不算在跑，列在 `[watch] idle-stop` 要求 abort／submit；只等使用者驗收的回報不再讓 watcher 一直重掛。
- worker 交棒認領沒人接手滿 6 小時、或工作線已關時，讀取任務時自動作廢，不需授權；已記下接手者的認領與總指揮鏈不變。
- `console.mjs task-clean --dir <狀態資料夾>` 會自動反查對應的筆記資料夾並在預覽寫出掃了哪個；找不到或有多個時明說並列候選，不再默默印「沒有需要清理」。
- 工作線資料夾對不上登記線（id、label、worktree 資料夾名）時，改看資料夾內最新檔案的修改時間，滿 14 天視為閒置；瀏覽器 profile 看自己的閒置天數。已登記的線仍須已結案滿 14 天，`closedAt` 處理不變；多條登記線共用同一資料夾名時，只要有一條沒結案就不掃。
- 路徑任一段（含工作線資料夾本身）名字含 `keep` 的檔案或資料夾一律保護（例如 `v9-keep`）；檔名被報告提到的保護照舊。
- 預覽把略過的工作線依原因彙總（個數、最多 10 行例子，`--json` 保留全部）；引用比對改用單一正規形式，真實筆記資料夾的預覽約快 3 倍。
- 清理仍然預設只預覽，`--approve` 之前 watcher 不會實際清任何東西。
- 面板按鈕改白話：專注帶是「看問題 9」「先放後面 8」「開面板 0」（字在前、數字在後，熱鍵不變），待決區同樣改名；佇列晶片不畫數字，寬度 80 欄以上的 1–7 熱鍵仍可按。
- 總指揮列移除 Pin 與 Ping 按鈕（`commander-pin`／`commander-ping` 指令與 watcher 邏輯照舊），改為「寫交接文件」「狀況」「繼續」「照推薦」：狀況與繼續只送這兩個固定字，不套用 Ping 的快取過期拒絕；照推薦只在第一個待決題帶有建議選項時出現，答案取自該題的建議。
- 移除 `v 操作` 模式：選中卡片的詳情直接帶「查看問題」與（封存的）「取消封存」，點擊執行；鍵盤 ↑↓ 只換項目。
- 新指令 `console.mjs task-clean`：預設只預覽，只處理已結案滿 14 天的工作線底下的截圖、`*.log` 與瀏覽器 profile，README、policy、decision-notes、handoff、history、`keep*`、被任務狀態或報告引用的檔案與未結案工作線一律不動；`--yes` 搬進垃圾桶並寫清單，`--restore <編號>` 還原，`--own` 清自己的 transcripts 與過大的 audit log。
- watcher 每天預覽一次並印一行「清理預覽」；只有執行 `console.mjs task-clean --approve` 後才每 7 天實際清一次（包含綁定的所有任務，沒有排除設定）。
- `console.mjs notify`：收件人改成「現任總指揮」——存活成員中最新一次 takeover 的分頁（之後沒有別的中控台再綁定），沒有 takeover 時才看唯一跑中控台的分頁；綁了任務的 worker、寄件人自己的分頁、前任都不再被當成總指揮（前任登記保留不刪）。範圍拒絕「不在本任務內」時說明怎麼修綁定、繞過要先問使用者。
- 送訊前檢查快取：`console.mjs send` 與 `notify` 先看對方最後一次回覆時間（`CLAUDE_CACHE_IDLE_MINUTES`，預設 55 分，與收件端的快取保護相同），超過就不送：send 回非零並要總指揮改開新 session、brief 帶這則訊息；notify 留在收件匣由 watcher 轉交並說明原因。讀不到紀錄時照舊送。
- notify 分三段狀態：herdr 收下只算「已送進」，要在對方對話紀錄看到這句（或排隊中）才算「已送達」；同 `--id` 重跑只補確認、不重送，沒確認的由 watcher 轉交。
- watcher 的收件匣先印出、再標已送達；印到一半當掉的訊息下次重印，不會消失。對方已收下的「已送進」訊息直接結案、不重印。
- watcher 逾時時，綁定的任務若沒有進行中的 run、待驗收的回報、收件匣訊息，也沒有在動的 session，改印 `[watch] idle-stop` 並不再重掛；只靠安靜時間不會停。
- 續命不再叫醒已交出 run／report（之後沒再動）或已交接的 session；使用者離線時連第一次續命也不送。一般完成的 session 照舊續命。
- takeover 收據新增「面板」一列（最近有面板輪詢才算 ok），Claude 名稱以本 session 的紀錄判定，最後一行加 `status=complete|incomplete|failed`；`takeover --locate` 列出 home 指向目前目錄的任務筆記候選（只列不選）。
- `task question ask` 與選單：題目或選項回指對話（上面、上一則、表格、第 N 題、見 report）或箭頭後沒內容時提醒（照樣登記，不拒收）。
- `console.mjs task --help` 不必綁任務就能看指令表；交易鎖被確認存活的程序持有時自動等待重試（最多試 3 次），其他鎖定照舊立即失敗。
- 專注面板：大任務建看板資料改成線性時間（時間線只掃一遍、項目／報告／工作線改用索引），一個 745 項、5694 事件的任務從 171 秒降到約 0.2 秒，`console.mjs focus` 不再超過 mod 的 60 秒上限；看板資料不再附原始時間線，Focus 輸出從 3.3 MB 降到約 0.5 MB。
- 綁定任務的面板輪詢失敗或逾時時保留畫面並計數，標頭時間、任務按鍵列、控制列與專注帶顯示「更新失敗」，滿一分鐘改「~ 資料 N 分前」，成功一次即消失；未綁任務維持第 3 次失敗才清空。
- 任務 CLI：題目、選項、下一步、等待與摘要超寬不再退件，面板存截短版、原文存 `*Full`；重問同 id 改寫同一題；`task read` 接 pipe 超過 64KB 不再被截斷。
- 任務 CLI：`item wait／park／resume`（還原原狀態）、`--blocked-by`、`line close`（預設預覽）、`report ack --settled --preview`；項目有未收回的 run 時 wait／park 回 `RUN_ACTIVE` 拒絕。
- `question answer --item … --next／--resume／--wait-on`、`--decision`：答案與項目變更同一交易；同答案同變更為 replay，變更不同回 `QUESTION_CLOSED` 拒絕。
- `task snapshot`（純讀）、`task reconcile --notes`（只列差異）、`task notes-sync --notes`（只寫 `panel-status.md`）；digest 第一段新增 `alerts` 分類。
- ask-panel：Stop 只認本 session 本回合真的寫進面板的題目；沒完成的選單在提醒標「選單沒有完成」。
- 離線開關 `console.mjs owner offline [--no-handoff]／online／status`（預設在線，行為不變）：離線時自動交棒只寫說明、watcher 暫停快取交棒、所有 session 擋選單；離線不是授權。
- 一鍵接手 `console.mjs takeover --dir [--notes] [--name] [--launch]` 與 `console.mjs identity [--sync]`：綁定、代數鎖、分頁改名、筆記 README、前任只列不關；身分拒絕訊息附三個值。
- `console.mjs notify`：worker 回報先存進任務收件匣再送現任總指揮，送不到由 watcher 轉交；watcher 排除自己的分頁；已交出 run／report 的 worker 不自動換人。
- 完成條件 `verifier: git-merged`；`hooks/outward-check.mjs`（預設關）：push／merge 後須 `task outward settle` 才放行 Stop。
- 任務 CLI：`run submit` 的 `--outcome` 只收 `success|partial|failed`，觀察改寫進 `--summary`；葉子項目必須帶 `--next`；同名的未完成項目拒絕重建；`run start --new-item`。
- 驗收雜訊：拒絕也能 ack、`report ack --settled`、reviewer 角色（`commander` 存成「總指揮」，`owner` 存成 `ownerName`）；只計目前的 pending。
- `task claim reconcile`：`--confirm` 以接手者 transcript 為證，`--void` 須指名授權；void 為終態，被取代的 session 不再計入。
- `linear.mjs` 新增 `state <票號> <狀態名>` 與 `estimate <票號> <數字>`，直接用鑰匙圈的 API key 改票的狀態與估點（不經 MCP；留言與開票仍須使用者）。
- 自動交棒的手動觸發只認本 plugin 的 `relay-roost:handoff`（與舊名 `worktree-console:handoff`）skill；使用者自訂的 `handoff` 或其他 plugin 的 `*:handoff` 不再被當成交棒要求（總指揮載入它開 worker 時不會誤交棒自己）；輸入指令也一樣，只有 `/relay-roost:handoff`（或 `/worktree-console:handoff`）算，單打 `/handoff` 不再觸發交棒。
- 任務交棒先判來源角色：工作線的 worker 依自己線的回條與交棒鏈交棒，不再被總指揮未確認的 claim 擋下，接手者也不會被綁任務或帶總指揮參數；總指揮角色要求本 pane、session、herdr 範圍與任務的精確登記。總指揮自己的交棒被未決 claim 擋住時，訊息會列出 claim ID、第幾代、原 session、來源與目的 pane 及下一步。
- 中控台問的題自動進面板「待回答」（預設關，`node hooks/ask-panel.mjs enable` 開啟；只對已登記且綁任務的中控台）：AskUserQuestion 選單每題自動登記（題目取標題＋最後一句裁到 28 格，全文放來源；建議選項去掉 (Recommended) 當建議），選完自動記成已答，已手動登記的同題不重複；每則訊息附上目前未答題與 `question answer` 指令；回覆結尾在聊天裡發問卻沒登記時，Stop 擋一次請中控台白話登記（不算連結裡的 `?`、「要繼續嗎？」、等待句與已註明面板上有的題）。

## 2.0.0

- 以 relay-roost 獨立發布（衍生自 worktree-console，MIT 與原作者版權照舊）：plugin 與 marketplace 名稱改為 `relay-roost`，安裝用 `/plugin marketplace add cih1120/relay-roost`；指令前綴改為 `/relay-roost:`，手動交棒仍認得 `/worktree-console:handoff`。
- 資料目錄改為 `~/.config/relay-roost/`、活動紀錄改為 `~/.relay-roost/`；依序可用 `RELAY_ROOST_HOME`／`WORKTREE_CONSOLE_HOME` 與 `RELAY_ROOST_LOG_DIR`／`WORKTREE_CONSOLE_LOG_DIR` 覆寫。不會自動改讀舊目錄；只有舊目錄在時，`console.mjs board` 與 `prompt` 印一行提示（設變數，或 `ln -s` 連到舊的設定與活動紀錄目錄）。
- 自己的外觀值改名為 `roost`，舊值 `fork` 仍可用。
- 新設定 `ownerName`（`config.json`，預設「使用者」）：待回答視圖標題、「等你」判定與留下 handoff 的提示都用這個稱呼；新任務的待回答視圖改名 `pending-owner.md`，既有的 `pending-hannah.md` 照常讀寫。
- 交棒前查外派的工具不再有預設路徑，需設定 `dispatchRuntime`（或 `AUTO_HANDOFF_DISPATCH_RUNTIME`）才啟用。
- 魔改版外觀：標頭的 repo 徽章文字改用各配色的文字色（Light 用亮底色），Light 不再字色與底色相同而看不見；面板底部「d 密集 · l 圖例 · v 操作」改用配色的灰色，隨 theme 換色。
- 自動交棒新增選填設定 `effortFromNote`（或環境變數 `AUTO_HANDOFF_EFFORT_FROM_NOTE`）：接手的新 session 依交棒說明裡的 `Effort:` 行決定 effort，沒寫時用設定的預設值；綁定任務的總指揮仍固定用 high。不設定時行為不變。
- 面板太矮時的提示改為「視窗太矮：再多 N 列才顯示清單」（放不下時「太矮，少 N 列」）；有本視窗按鈕但讀不到任務資料夾時，session 清單放不下一張卡也顯示同一提示，只留分頁與按鈕，不再讓方向鍵移動看不見的選取。
- 任務面板：第一列往上不再先落在看不見的兩個停靠點（t／g 熱鍵按鈕）；它們移到面板最後，t／g 照常可用。
- 任務面板：選中最後一張卡後用滾輪往上捲，下一次輪詢不再把窗口拉回底部；滾輪捲動後輪詢不移動窗口，選取再移動才重新跟隨。
- 未綁任務的面板遇到 `console.mjs focus` 單次失敗不再整個清空：保留最後一次的面板並在底部操作列提示「~ 資料 N 分前」（不滿 1 分鐘寫「更新失敗，保留上次資料」），連續失敗 3 次才清空，任何一次成功即歸零。
- 魔改版（`fork`）外觀現在遵守 `config.json` 的 `motion: false`：所有動畫（待授權呼吸、待回答交替、新到閃爍、進度滑動、handoff 撰寫中）一併停止；README 與 FORK.md 的說明及外觀範例同步（範例改為預設的 `fork`）。
- 本 session 還有外派（dispatch.sh）在跑時，自動交棒（手動、context、快取三種觸發；Orca 與 herdr）與訪談轉執行都不啟動接手 session：不認領、不開新分頁、不關舊分頁，印出逐筆外派清單，外派結束後同一個觸發再停一次即照常交棒。查詢結果無法確認也擋下；不因 `waitForBackground` 的延後次數或時間放行。watcher 的快取交棒遇到外派先暫緩並每輪重查，外派結束才送出一次。需設定 `dispatchRuntime`（或環境變數 `AUTO_HANDOFF_DISPATCH_RUNTIME`）；沒設定時行為與以前完全相同。
- 正本任務的初次與復原交棒改在來源保護程序真正關 pane 前查外派；仍存活或無法確認時保留來源及交接旗標。訪談轉執行先核對宿主目前 session 與歷史身分，不一致即拒絕；宿主不回報身分（Orca）時改用歷史記錄，歷史也沒有才拒絕。外派完成通知造成停止時間改變時，watcher 保留同 session 的暫緩交棒，清空後只送一次；使用者回覆或 session 更換才清除。既有不明啟動保留旗標並提示核對；可證明尚未呼叫建立的失敗才移除旗標並明說未啟動。
- Orca 已呼叫宿主建立但未取得 handle 時，明確回報啟動結果不明並保留交接旗標；只有建立前即被拒絕才移除旗標。補驗宿主 session 身分缺失時不查外派、不建旗標，以及含單引號路徑的復原指令可直接執行。
- Focus 輪詢共用同次終端快照；階段資料在設定目錄快取最多 30 秒，HEAD 或工作樹自身的 index 時間變更立即失效。未追蹤、未暫存檔案及遠端追蹤 ref 的變化（例如 push）最晚於快取到期後更新。
- 同步唯讀 git 與 herdr 呼叫加入 10 秒逾時；worktree 建立／移除與 branch 刪除統一使用 120 秒，避免套用讀取期限。投遞前仍重新核實 session 與操作權限。
- 階段快取要求 rev-list 與 status 成功；缺少 upstream、origin/HEAD 或本機 base 的正常探測結果仍可快取。任何 git 逾時或訊號中止都不保存，下次輪詢重新計算。

以下是改名前 worktree-console 的版本紀錄。

## 1.2.0

- Switching tabs right after `0` opens the side panel no longer leaves the highlight on a card number; it lands on the selected card's name.
- Removed the `狀態` command: typing it now goes to the conversation like any other text, and the side panel opens only from the band's `0`. On Claude Code 2.1.295 and later a dropped prompt stays in the input box, which kept the panel from taking the keys.
- Removed the reply-habit memory: the reply list no longer has a 你通常會回 column, nothing asks to remember a habit any more, and `memory.mjs` with its replay, remember and decline commands is gone. The scripts no longer read or write `~/.worktree-console/memory.md`; an existing file is left as it is.
- `0` opens the side panel at any terminal width; it no longer waits undrawn below 144 columns.
- `config.json` is read only in the console's own tab, so another tab never toasts about it, and a file that is not valid JSON now toasts once instead of silently falling back to the defaults.
- ✨ on a queued name now counts as two columns when the band lays out its keys.
- `neutral-light`, `gruvbox` and `light` borders now reach at least 3:1 contrast against their panel backgrounds; gruvbox's selected frame uses `#fbf1c7` so it differs from its secondary text.
- Added optional `neutral-light`, `dracula`, `gruvbox`, and `light` themes through `config.json`; the classic appearance ignores the theme.
- Named themes now paint their own side-panel backgrounds, including card spacing and unused rows; neutral and classic continue to follow Claude Code. Dracula borders use `#9aa1c2` to remain visible on `#282a36`. Ink border cells and Claude Code's own frame retain the host background.
- The refined focus-band reply count uses the theme's dim text color, while its trailing rule retains the border color; neutral colors remain unchanged.
- The focus panel now defaults to a refined appearance with compact status icons, terminal-native neutral colors, responsive stage labels, and optional animation. Configure `appearance`, `theme: neutral`, and `motion` in `config.json`; choose `appearance: classic` to keep the original look and shortcuts.
- Fixed refined focus-band hidden queue counts and question-height budgeting; narrow card headers no longer reserve unused trailing spaces.
- Corrected narrow-card header regression fixtures and drawn-tree lookup so both normal and archived cards are checked for complete names and full-row width at 46 and 36 columns.
- Only the primary question alternates ◆/◇ every 900ms. Every visible authorization ◆ breathes together (1.2 seconds blocked, 0.6 seconds dim), while its label and focus-band rail retain the blocked color. Rendering updates only when the visible animation frame changes; working sessions and errors remain static.
- Refined cards show the stage as a grey tag at the right of the header from 46 columns up, and first in the bottom row below that; 未開工 is omitted. Every status has its own colour: 已回覆 gets bright cyan, 待授權 moves to bright magenta for contrast, 異常 to bright red. Hierarchy by subtraction: the focus band's session name is the one bold lead; status labels, repo rules, counts and the footer stay regular or grey, and only a leading count in a summary (`1 未核對`) lifts to the foreground. The band's name is plain text now; `9: 顯示問題` prints the question. Classic keeps its look, but switching tabs and choosing cards change in both appearances: a tab key (pressed again too) puts the selection and keyboard focus on that tab's first card, ↓ then moves one card from there, and `0` reopens the panel on 待回覆 with the band's question selected.
- 修正 refined 窄版分頁列：不足 46 欄時僅縮短未選分頁為快捷鍵與計數，所選分頁保留完整名稱與計數，底線同步對齊；維持單行以防計數覆畫首卡標頭。46 欄以上維持完整標籤；classic 沒有這條分頁底線，分頁列照舊。回歸測試直接檢查隔離 tmux 中的真實終端畫面，不再以元件樹模擬裁切。

## 1.1.0

- Focus pane cards keep only one line for the question: grey, never bold even when chosen, cut with `…` when too long, and no options. The repo / ticket line at the bottom is a darker grey.
- A pushed session that stops and waits on you stays in 待回覆 instead of dropping off the band, the pane and the board list. The stage 已 push is renamed 已推送.
- `console.mjs prune` lists merged branches and worktrees, and deletes them only with `--apply`.
- Handoff: a session is told its context usage once each time it crosses 30/50/70% (off until `context-notice.mjs enable`).

## 1.0.0

- First standalone release. worktree-console, the handoff skill, the auto-handoff, console-log and focus band hooks, and the focus-show mod moved here from agent-skills.
- The console reads a prompt file when it loads: the near-empty built-in `references/prompt.md`, or your own `~/.config/worktree-console/prompt.md`. Its `## 中控台` section holds extra console rules.
- Kickoff interview: when your prompt has a `## 需求訪談` section, every ticket starts with an interview (goal, acceptance criteria, non-goals) before any coding, then the goal goes to a fresh session. No other plugin is needed. `templates/prompt.md` is a ready-to-copy example; the README lists the format the console relies on.
- herdr: new tabs go to the workspace named after the repo (lowest number when several share the name), or a new one; `console.mjs move` moves a stopped session to another workspace and keeps its conversation and ticket.
- Branch naming rules now ship inside the plugin (`references/branch-naming.md`).
