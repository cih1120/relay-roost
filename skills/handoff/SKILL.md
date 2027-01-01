---
name: handoff
description: 立刻把目前的 Claude Code session 交棒給新 session：先寫交棒說明，Rex、Orca 或 herdr 內自動開新分頁接手並關掉舊的，其他終端機只寫說明並提示。也管自動交棒（context 用到上限一定比例時自動換手）的開關與比例。Use when 使用者輸入 /relay-roost:handoff、說「現在交棒」「換新 session 接手」「handoff now」，或要開關、調整自動交棒。
---

# Handoff
撰寫交接原因、名稱或交接訊息前，先讀 [task-writing](../task-writing/SKILL.md)。


交棒的實際流程由本 plugin 的 Stop hook（`hooks/auto-handoff.mjs`）執行，這個 skill 只負責觸發與設定。

## 手動交棒（使用者輸入 `/relay-roost:handoff`）

不要開始新的工作，也不要自己寫交棒說明：用一句話回「收到，結束這一輪後開始交棒」就結束這一輪。Stop hook 會擋下並告訴你交棒說明要寫到哪個檔、要寫哪些內容，照它做即可。用量沒到門檻、自動交棒沒開啟也照樣交棒。

## 自動交棒的設定

設定檔在 `~/.config/claude-handoff/config.json`，用 hook 腳本改（`<root>` 是本 skill base directory 往上兩層的 plugin 根目錄）：

| 指令 | 作用 |
| --- | --- |
| `node <root>/hooks/auto-handoff.mjs enable` | 開啟自動交棒 |
| `node <root>/hooks/auto-handoff.mjs disable` | 關閉（之後的 session 也不再詢問） |
| `node <root>/hooks/auto-handoff.mjs ratio 0.3` | 門檻改成上限的 30%（預設 40%） |
| 設定檔 `cap`（正整數 tokens，預設 250000） | 絕對上限：門檻是「視窗 × 比例」與 `cap` 取小，所以 1M 視窗預設在 250k 交棒、200k 視窗在 80k |
| `node <root>/hooks/auto-handoff.mjs status` | 看目前設定 |

- 門檻照 session 實際的 context 上限算：200k 的模型 40% 是 80k；1M 的模型 40% 是 400k，但被 250k 上限壓住，在 250k 交棒。
- 單一 session 不想參與：啟動前設環境變數 `AUTO_HANDOFF_OFF=1`（門檻、快取到期與額度重置後開下一任都不觸發，手動交棒照樣可用；總指揮的接手者啟動時就帶著它）。
- 交棒說明預設寫在 `~/.config/claude-handoff/notes/<session id>.md`；session 綁了任務時改在 `~/.config/claude-handoff/scopes/<任務雜湊>/notes/<session id>.md`（sessions、events 同理）。
- 另有 context 用量通知（預設關閉）：`node <root>/hooks/context-notice.mjs enable`，用量跨過 30%／50%／70% 時各告知 session 一次（`bands 20,40,60` 改門檻、`disable` 關閉、`show` 看目前用量）；`AUTO_HANDOFF_OFF=1` 同樣不通知。

## 進階設定（都是選填，不設就跟沒有這些鍵時完全一樣）

寫在同一個 `config.json`：

| 鍵 | 型別 | 作用 |
| --- | --- | --- |
| `claudeArgs` | 字串陣列，例如 `["--model", "opus[1m]", "--effort", "medium"]` | 接手的新 `claude` 多帶這些參數（herdr 放在 `--` 之後、`-n` 之前；Orca 放在 `claude` 之後）。環境變數 `AUTO_HANDOFF_CLAUDE_ARGS`（shell 規則切字，如 `--model opus`）設了就蓋過設定檔。不是字串陣列、或引號沒成對時忽略，並把原因記在 event 的 `claudeArgsIgnored`。 |
| `afterNote` | 指令字串 | 交棒說明與 hook 附錄寫完後執行（`sh -c`，工作目錄是 session 的 cwd），環境變數 `HANDOFF_NOTE`（說明路徑）、`HANDOFF_SESSION`、`HANDOFF_CWD`、`HANDOFF_TASK`（綁定的任務資料夾，沒有則空字串）。結束碼 0 且只印出一行、已存在的絕對路徑時，給新 session 的接手指令改用那個路徑（例如把說明複製到專案自己的資料夾）。其他結果（非零、逾時、空輸出、相對路徑、檔案不存在、多行）都退回原說明路徑，並記在 event 的 `afterNote.outcome`；逾時預設 15 秒（`AUTO_HANDOFF_AFTER_NOTE_MS` 可改），不會卡住交棒。 |
| `noteInstructions` | 文字，或一個可讀檔案的絕對路徑（可用 `~/`） | 接在「請模型寫交棒說明」那段話的最後，用來要求自己的說明格式。是路徑但讀不到時什麼都不加。 |
| `effortFromNote` | `low`／`medium`／`high`／`xhigh`／`max` 之一 | 開啟後，接手的新 session（綁定任務的總指揮除外，它固定 `--model opus[1m] --effort high`）帶 `--effort <值>`：值取最終交棒說明（`afterNote` 換過路徑則用換過的）裡第一行 `Effort: <值>`，沒有這行、讀不到或不是上面五個字之一時用設定值；`claudeArgs` 裡原有的 `--effort` 會被換掉，只留一個。event 記 `effort: {value, source}`（`source` 是 `note` 或 `default`）。總指揮的接手者不套用：`claudeArgs` 照舊、event 不記 `effort`，後面釘的 `--effort high` 為準。`Effort:` 不分大小寫，值寫在同一行、後面不加標點。設定值不是上面五個字之一時整個不套用，參數與沒設時相同，原因記在 event 的 `effortIgnored`。環境變數 `AUTO_HANDOFF_EFFORT_FROM_NOTE` 設了就蓋過設定檔。要模型寫出 `Effort:` 行可搭配 `noteInstructions`。 |
| `waitForBackground` | 布林，預設 `false` | 開啟後，「context 用量達門檻」的自動交棒遇到本 session 還有背景工作在跑（`run_in_background` 的 Bash，以及帶不帶 `run_in_background` 都算的 Agent／Task 子代理，沒帶的由非同步啟動的結果辨認；對話紀錄裡還沒有 completed／failed／killed／stopped 的完成通知；指令含 `watch.mjs` 的中控台監看不算，接手者會用 `--takeover` 重掛）時先不交棒：不擋、不要求寫說明，這一輪正常結束，下一次 Stop 再判斷；event 記 `deferred: "background"`、`background`（還在跑的數量）、`deferrals`（連續延後次數）。連續延後到 `waitForBackgroundMax`（正整數，預設 20）次後照常交棒，並在 event 的 `backgroundWait` 記下。子代理的紀錄檔 15 分鐘內有更新時照樣延後，但不計入 `waitForBackgroundMax`（event 另記 `liveAgents`）。放行時交棒說明列出中斷的工作，每個子代理附上它的紀錄檔路徑。手動 `/relay-roost:handoff` 與快取到期的觸發不受影響。對話紀錄讀不到或解析不了時照常交棒。環境變數 `AUTO_HANDOFF_WAIT_FOR_BACKGROUND`（`1`／`0`）設了就蓋過設定檔。 |
| `dispatchRuntime` | 路徑（可用 `~/`），無預設 | 自動交棒與訪談轉執行用它查「本 session 有哪些外派（dispatch.sh）還在跑」：有、或查不出來（結束碼 2、當掉、逾時 5 秒、輸出不對）就不啟動接手 session、不關舊分頁，印出逐筆清單與下一步；外派結束後再停一次即照常交棒，沒有逾時或次數放行。真正要交棒前先建 `${TMPDIR:-/tmp}/claude-dispatch-running/.handoff-<session id>`，讓 dispatch.sh 拒絕新外派；接手者還沒啟動就失敗會移除，已啟動或結果不明則保留並說明（確認沒有交棒在跑再手動 `rmdir`）。環境變數 `AUTO_HANDOFF_DISPATCH_RUNTIME` 設了就蓋過設定檔，設成空字串則關閉。設定檔與環境變數都沒設時完全不查，行為與沒有這個功能時相同。 |

`status` 會列出已設定的這幾個鍵。

## 交棒時會發生什麼

1. Stop hook 擋下，要模型把交棒說明寫到指定檔；連停 2 次都沒寫，hook 從對話紀錄擷取一份保底（最初指令、`/goal` 原文、最後幾則對話、`git status`）。
2. hook 在說明最後附上：最後一則在等使用者回答時的問題原文、進行中的 `/goal` 原文與「收工前須在本 session 重新執行並貼出 `/goal` 全部證據」。
3. Orca 或 herdr 內（依 `HERDR_ENV=1`、`ORCA_TERMINAL_HANDLE` 判斷，herdr 優先；herdr 在同一個工作區開新分頁）：開新分頁（同一工作目錄、同一個 `--permission-mode`）→ 等就緒 → 送接手指令 → 確認送達 → 有 `/goal` 就送同一段並確認畫面出現 `Goal set` → 關舊分頁。任一步失敗都不關舊分頁，並告訴使用者卡在哪一步。
4. Rex 分頁：綁定任務的總指揮不換代，手動交棒也只寫說明。其他 session 照第 3 步，接班分頁開在同一個 Rex 視窗、不搶畫面，不會開到 herdr；還有背景工作在跑、輸入框有沒送出的字或讀不到輸入框時，保留舊分頁並標「（已交接）」。
5. 其他終端機：提示一次「自動交棒只支援 Rex、Orca 與 herdr」與交棒說明的路徑（有 `/goal` 時附原文），由使用者自己開新 session 接手。
