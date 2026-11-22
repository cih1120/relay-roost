# herdr 模式

`<base>` 是 worktree-console 的 base directory。中控台在 herdr 分頁裡開（`HERDR_ENV=1`）就是 herdr 模式，在 Orca 分頁裡開（有 `ORCA_TERMINAL_HANDLE`）就是 Orca 模式；沒有設定檔、沒有預設值，也不混搭（在 Orca 開的中控台不管 herdr 的 session，反之亦然）。兩者都不是時腳本直接報錯「只支援 Orca 與 herdr」。herdr 連不上時腳本報 `herdr-unreachable`，不會改用 Orca。

## 跟 Orca 模式不同的地方

| 項目 | herdr 模式 |
| --- | --- |
| 啟動檢查 | `herdr status`：`server` 段的 `status: running` 才繼續，否則停下回報 |
| 代號 | 子 session 的 handle 是 herdr 的 pane id（例如 `w2:p3`），`send --terminal`、`--from` 都用它 |
| repo 名單 | herdr 目前開著的工作區所在的 repo，加上中控台記住的 repo（開工或掃描時遇到就記，存在 `~/.config/relay-roost/herdr-repos.json`）；工作區關掉後該 repo 的票照樣在。第一次用主 checkout 完整路徑帶 `--repo`，之後可以只寫 repo 名稱 |
| 票號 | 開工時中控台自記 worktree 路徑↔票號、暱稱、是否做需求訪談（`herdr-worktrees.json`）；沒記到的照 branch 名稱推 |
| Linear | 一律用 `<base>/scripts/linear.mjs`（直接呼叫 Linear API，Orca 關著也能用），不用 `orca linear` |
| 新 worktree 的位置 | herdr 設定檔 `[worktrees] directory`，沒設就是 `~/.herdr/worktrees/<repo>/<資料夾名稱>` |
| 新分頁放哪個工作區 | 只看工作區名稱：放進名稱等於 repo 資料夾名的工作區（同名的有多個就選編號最小的），沒有就新開一個以 repo 名命名的工作區；分頁目前在哪個資料夾（cd 過）不影響 |
| 狀態 | 多一種 **⚠️ session 異常，需手動排程**（見下） |

## 指令

| 指令 | 用途 |
| --- | --- |
| `console.mjs start --repo R --branch B --dir <資料夾名稱> [--ticket KEY-n \| --name <暱稱>] [--interview] -- <首則指令>` | herdr 模式的開工：建 worktree（預定 repo 已有 worktree 用著 B 就沿用、不改自記紀錄）、自記票號、在該 repo 的工作區開分頁啟動 claude、送首則指令。印 `worktree: <path>` 與 `terminal: <pane id>`；失敗印 `[票號] 未開工：<原因>` 並 exit 1 |
| `console.mjs open --path P [--continue]` | 在沒有 claude 分頁的 worktree 開一個（`--continue` 接續上次對話），印 `terminal: <pane id>` |
| `console.mjs move --repo R <代號>[#n] [--to <工作區名稱>]` | 使用者說「把 <代號> 搬到 <工作區>」或「把 <代號> 搬回去」時跑：在目標工作區開新分頁、`--resume` 接續同一段對話、登記到原對話檔與票號，接上後才關舊分頁。不帶 `--to` 搬回 repo 名的工作區（沒有就新開）；`--to` 的工作區不存在就拒絕、不新開；已在目的地就回一句不用搬。只搬停下來的 session（⏸、💬、💤），執行中、等授權、異常一律拒絕。輸出逐字轉貼；失敗時舊分頁保留 |
| `console.mjs misjudge --repo R <代號>[#n] <實際狀態>` | 使用者說「<代號> 狀態錯了，其實是 X」時跑：記一筆人工誤判（看板當下顯示、herdr 原始狀態、使用者說的實際狀態），輸出逐字轉貼 |
| `console.mjs herdr-report [--since 7d] [--out <檔案>] [--notes <試跑筆記.md>]` | 試跑評估報告（HTML），印報告路徑與結論段，原樣轉貼；`--notes` 把筆記裡每個 `- ` 開頭的行列成「試跑中發現的問題與處理」 |
| `linear.mjs issue <票號>`、`linear.mjs todo`、`linear.mjs state <票號> <狀態名>`、`linear.mjs estimate <票號> <數字>` | 讀票（含母票與子票）、列待開工的票、改票的狀態、改估點（只此兩項可寫）；加 `--json` 給程式讀 |

其餘指令（`board`、`detail`、`resolve`、`answer`、`send`、`reply`、`after-send`、`close`、`await-start`、`handoff`、`archive`、`watch.mjs`）用法與 Orca 模式相同，腳本自己依環境選 herdr。〈指揮〉裡寫 `orca terminal …` 的步驟在 herdr 模式改成：讀畫面 `herdr pane read <pane id> --source visible`、送按鍵 `herdr pane send-keys <pane id> <鍵>`、開 claude 分頁 `console.mjs open`。

watcher 啟動與接手沿用 skill 的同範圍鎖：每個任務一支，未綁任務共用 global。`watch.mjs --takeover` 只停止本範圍且程序身分吻合的 watcher，未綁任務的 global 範圍會拒絕（要先 `task-bind`，或使用者明說要接手全機中控台才加 `--takeover-global`）；殘留鎖由腳本核對，不清理其他任務的程序。

## 總指揮一次接手

在新總指揮的 Herdr pane 執行 `node <base>/scripts/console.mjs takeover --dir <任務正本資料夾> [--notes <筆記資料夾>] [--name <名稱>]`：核對並綁定任務、鎖內分配代數、替獨占分頁改名、更新格式相符的筆記 README，最後列出 watcher、Claude 名稱與任務現況的逐步收據。前任分頁只列出保留，絕不關閉。同一 session 與 pane 重跑沿用代數；尚未有 session 身分時不判定為同一次接手。

腳本不會自行啟動背景 watcher，也無法替已啟動的 Claude 改對話名稱；照收據執行 `watch.mjs --takeover` 與 `/rename`。收據另有「面板」一列：最近有面板輪詢才算 ok（只代表面板在要資料，不代表畫面已畫出）。最後一行的 `status=complete` 才算接手完成；`incomplete` 表示還有「要你做」的項目，做完重跑 takeover 確認（同一 session 重跑沿用代數）；`failed` 時結束碼為 1。不知道任務資料夾時先跑 `console.mjs takeover --locate`：從總指揮登記與交接回條找出 README 第 1 行 `home:` 指向目前目錄的筆記資料夾，列出正本、最新交接與接手指令，只列不選。Morgan 在尚未啟動 Claude 的普通 Herdr shell pane 可加 `--launch`：只完成綁定並算出代數，不寫收據、不改分頁、不動筆記，以前景 `claude -n <分頁名>` 啟動接手指令；新 session 自己跑 takeover 時會拿到同一個代數並完成其餘步驟，不必手打 `/rename`。

綁定之後的「身分核對」確認三個值一致：本 pane 的登記檔 session、herdr 回報的 agent session、本 session。同一分頁換過 Claude session（`/clear`、重開、接手）時 herdr 可能還記著舊的，takeover 會替本 pane 送一次與 herdr SessionStart hook 相同的 `herdr pane report-agent-session <pane> --source herdr:claude --agent claude --agent-session-id <本 session>`；仍不一致就失敗並印出三個值，筆記 README 不改。只想核對或修身分時用 `console.mjs identity`（只印三個值）或 `identity --sync`（重綁本 pane、回報 herdr）；總指揮動作被「session 身分已變更」拒絕時，訊息會列出同樣三個值。


## 開工（取代 kickoff.md 的 orca 步驟）

1. 讀票：`node <base>/scripts/linear.mjs issue <KEY-n>`。回傳已含母票（`母票：…`）與母票的 branch，不必另外反查；其餘對齊步驟照 `kickoff.md`。
2. 鑰匙圈沒有 Linear key 時，`linear.mjs` 會報錯並印出設定指令，不改剪貼簿：原樣轉貼它的輸出，請使用者自己在終端機執行。**不要請使用者把 key 貼進對話，也不要自己跑 `security add-generic-password`。**
3. 開工：`console.mjs start --repo "$TARGET" --branch <預定 branch> --dir <資料夾名稱> [--ticket <母票號或 KEY-n> | --name <暱稱>] [--interview] -- "<首則指令>"`，再照 `kickoff.md` 第 3 步跑 `await-start`。`--ticket` 照 `kickoff.md` 第 1 步的規則：有母票（對齊時確認過）就帶母票號，否則帶這張票本身；首則指令也照第 4 步的母票寫法。`未開工：新分頁沒就緒` 時用 `herdr pane read` 看畫面，trust／onboarding 對話框用 `herdr pane send-keys` 回應後再送首則指令。

## 狀態怎麼判斷

herdr 只回報 idle／working／blocked／done／unknown，中控台再讀子 session 的對話紀錄（herdr 給的 session id，或 console-log hook 登記的檔案）補上細節：

- blocked：紀錄最後一筆還在等的工具是提問選單 → 💬 等待回應（選項從紀錄讀出）；其他工具 → 🔐 等待授權（附工具名稱與內容）。
- unknown：紀錄最後一筆是 Claude 回完話 → 照一般規則判 ⏸ 回覆完畢或 💬 等待回應；工具還在跑 → 🔄 執行中，畫面上開著授權框或選單 → 照 blocked 規則分類。
- idle／done：herdr 看過的完成也會變 idle，所以紀錄裡下過指令且回完話就算 ⏸ 回覆完畢，沒下過指令才算 💤 閒置。
- blocked 或 unknown 但紀錄讀不到（hook 沒登記、檔案損毀）→ **⚠️ session 異常，需手動排程**：排在待回覆與專注排隊的最前面，詳情附子 session 畫面；使用者回它時原文照送（打字＋Enter，不轉成 a、b、c），送完回一行 `[代號] 已原文送出（session 異常，請到分頁確認）`。

每次讀狀態腳本都會在 `~/.config/relay-roost/herdr-audit.jsonl` 寫一筆對照紀錄（herdr 原始狀態、中控台顯示的狀態、只從對話紀錄與畫面推出的狀態，三者不一致時標出），中控台不讀、不改它。

## 交棒與 `/goal`

`console.mjs handoff` 與自動交棒在 herdr 一樣可用，送文字走 `herdr agent prompt`。實測 `/goal` 連同前綴超過 800 字元會被 Claude Code 收成貼上內容而不執行（800 字元以內正常），所以 `/goal` 長度規格照 `handoff.md` 不變。

自動交棒給接手 session 的指令看舊 session 的身分：已登記為中控台且綁了任務，接手指令要求先 `task-bind <任務>`（印出的路徑要等於該任務，不符就停下回報）再載入本 skill 並用 `--takeover` 掛 watcher，hook 也會在開新分頁後先替新 pane 預先綁好任務（該 pane 已有登記檔就不動、失敗時只撤自己綁的）；登記過但沒綁任務的 global 中控台，接手指令明說不自動接手中控台、不掛 watcher；非中控台但有綁任務的 session，新 pane 同樣預先綁定。Orca 仍照上游：登記過的中控台直接 `--takeover`。

herdr 自動交棒只在舊 session 已登記為中控台且綁定任務時，替接手 Claude 加上 `--model opus[1m] --effort high`，不再沿用全機預設模型與 effort；名稱與既有權限模式照常傳入。worker、非中控台及未綁任務的 global 中控台不加這兩個參數，Orca 與 `console.mjs start/open/move` 維持原行為。

## 試跑與評估

使用者要看 herdr 版準不準時跑 `console.mjs herdr-report`，把印出的路徑與結論段原樣貼出。結論只有兩種：「herdr 版可以放心用」（補判斷後 session 異常佔全部狀態讀取不到 5%，且人工誤判裡沒有任何一次「實際在等使用者回應或授權，看板卻顯示執行中或回覆完畢」），或「還不行＋原因」。

## worker 回報：`console.mjs notify`

worker 交回報用 `node <console.mjs> notify --dir <任務正本資料夾> --line <工作線> --text <一句話> --report <報告路徑>`，不要在交接文件寫總指揮的 pane 代號，也不要自己打字進總指揮分頁。指令只把回報存進任務收件匣，並印出現任總指揮（最新一次 takeover 的存活分頁；綁了任務的 worker、前任與寄件人自己都不算）或找不到的原因，以及這個任務有沒有 watcher 在跑（沒有就要等總指揮重新掛上才會轉交）；它從不打字進總指揮分頁。總指揮的 watcher 在總指揮分頁停下（done／idle）時以 `[收件匣]` 轉交；總指揮正在工作、開著選單或授權提示時先留著，下一輪再看，不丟、照順序。要讓重送不重複，給 `--id <名稱>`（英數字、底線、連字號）：同 id 重跑只存一則；不給 id 時每次都是新的一則。
