# Agent Instructions

`AGENTS.md` is the canonical source of repository agent instructions; `CLAUDE.md` only imports it.

## Tests

- Inside a herdr tab, always run tests as
  `env -u HERDR_ENV -u HERDR_PANE_ID -u HERDR_WORKSPACE_ID -u HERDR_TAB_ID npm test`.
  Otherwise the handoff tests (and others that open tabs) open real tabs in
  your herdr session.
- The focus band and `/focus-show` mod tests (`*.test.tsx`) run with
  `npm run test:focus` and `claude plugin test mods/focus-show`.
  `test:focus` first runs `test/fixtures/capture-m3b-focus.mjs`, which drives
  this checkout's CLI and writes the untracked
  `test/fixtures/generated/task-m3b-focus.mjs` the Focus tests import; a bare
  `claude plugin test .` without that capture cannot load them.
- Every `test/*.test.mjs` first imports `test/fixtures/isolate-env.mjs`
  (strips HERDR_/ORCA_ variables, points HOME and every state directory at a
  temp folder); `test/check-isolation.test.mjs` fails when one does not.
- A check against a real herdr goes through `test/live-check.mjs` only:
  `export RELAY_ROOST_HOME="$(mktemp -d)"` first (it refuses to run without it,
  outside a temp folder, or on a real state directory), then `run -- <cmd>`
  (no HERDR_/ORCA_ variables or session id, so it cannot reach a real pane),
  `tab-create`, `send-keys`／`send-text` (only to panes this sandbox opened)
  and `teardown`. `RELAY_ROOST_HOME` alone also moves the activity log
  (`$RELAY_ROOST_HOME/log`).

## Versioning

- Bump `version` in `.claude-plugin/plugin.json` (SemVer) when publishing
  changes, in its own `chore:` commit together with a new `## <version>`
  section at the top of `CHANGELOG.md`.
- `mods/focus-show` is a separate plugin with its own `version` in
  `mods/focus-show/.claude-plugin/plugin.json`. Bump it whenever anything
  under `mods/focus-show` changes; `npm test` fails otherwise.

## Language

Skill bodies, references, script output and test strings are Traditional
Chinese. Keep them that way; code identifiers, comments and commit messages
are English.
`skills/task-writing/SKILL.md` is English by explicit user request.

## Theme and status icon (fork)

- 魔改版外觀（`appearance: roost`，舊值 `fork` 仍可用）與任務分頁的 hex 色碼集中於 `board-theme.ts`，focus band、commander 按鈕與卡片共用 tokens；config 的 `theme` 決定這組 tokens（dracula、gruvbox、light，`neutral` 系列退回 dracula），所以三者一起換色。標頭徽章底色固定 `PILL`，字色是各配色的 `pillText`。專注帶按鈕的熱鍵字（9／8／0）由宿主 Button 的 `hotkey` 自畫、無法換色，Light 下對比偏低，是已知限制。上游 `refined`／`classic` 外觀的色碼照上游放在 `console-theme.ts` 與 `worktree-console-focus.tsx` 開頭的 `STATUS_BG`、`STAGE_BG`、`TAG_FG`、`CORNER_FG`、`EMPTY_BORDER`，不搬進 `board-theme.ts`。
- `status-icon.ts` 動畫只給需要使用者處理的狀態（round14-motion-spec.md）：工作中靜止 ✳；待回答只有 `primaryKey()` 選出的首要題 ◊／⋄ 每 900ms 交替，其餘待回答固定 ◊；所有可見待授權 ⊛ 都明暗呼吸（共用 tick，blocked 1.2s／text3 0.6s）；異常與卡住永遠靜止（紅色＋!）。新到閃一次（300ms，◊ 與 ⋄、其他符號與 · 交替，共 6 格）後停。帶與任務列共用 session／line key，同一目標帶優先動畫，不因隱藏帶而另選第一列。
- 魔改版符號（預覽 fork 版）：待辦 ◊ 待回答、! 受阻、⍚ 待驗收、➞ 進行、◦ 待辦、= 停泊、✓ 完成、✗ 取消、✶ 未核對，集中在 `skills/worktree-console/scripts/fork-glyphs.mjs`，文字待辦、文字看板與 Focus 共用；共用核心 `renderTaskGraph` 預設仍是上游那組，fork console 傳入魔改版符號。全部新符號都是 East Asian Width N（單格），不加入 display-width 的歧義清單。
- 動畫共用單一 150ms 時鐘，只更新影格與重繪、不輪詢資料。同時最多首要題、一則新到、事件／已確認 writing 的 handoff 各一處；事件依實體任務、穩定 session／line 身分與時間去重；首次載入不算新到，沒名額停格、不排隊補播。沒有可見動畫或停用專注時取消並歸零。
- 綁定正本任務時 Focus 帶只有一行摘要：「🔴 回答 N · 🟠 驗收 N（最久 N 天）· 🟡 看一眼 N · ⚪ 在跑 N」，數字是看板 `summary`＝`question-card.mjs` 的 `statusCounts`，與 `task status` 第二行及「在跑」標題同一個計數；點一下跑 `task status --dir` 經 focus-show 印「狀況」，右邊只留「開面板 0」，沒有看問題／先放後面、佇列與 1–7 熱鍵，窄版先拿掉「（最久…）」再截短。未綁任務或 Markdown 任務維持下面的舊帶。面板裡待決框下緣的看問題 9／先放後面 8 不動。
- Focus 帶維持 S0 底板與 S1 圓角卡片，問題單列截斷；低高度依序移除佇列、底板 padding、框線。按鈕字樣為「看問題 9」「先放後面 8」「開面板 0」，數字在字尾；佇列晶片不畫數字，≥80 欄的 1–7 熱鍵掛在高度 0 的隱藏按鈕上（真實終端測試已驗宿主會登記），佇列隱藏時仍有效；窄版只保留 0／8／9。

## 四段清單 (fork)

- 待辦分頁在任務有 `.console/item-evidence.json` 時改畫四段清單（要你出手／可以動了／我這邊推進／在等），沒有就照舊畫待辦樹。資料在 `overview.mjs`，檔案由使用者自己的核對工具寫（契約見 docs/configuration.md）；第一次要手動產生檔案才算啟用，不從帳本猜（別的專案也可能有同號 MR）。
- 面板開著（`focus --pane-open`）且上次核對超過 10 分鐘，`refreshEvidence` 在背景重跑，3 分鐘內不重試；工具由 `RELAY_ROOST_EVIDENCE_TOOL`／`WORKTREE_CONSOLE_EVIDENCE_TOOL` ＞ config 的 `evidenceTool` 決定，沒有預設路徑，變數設空字串關閉。
- 跟目標分支衝突的 MR 排在「可以動了」最前面。`conflicts` 由核對工具重算後寫入；查詢失敗沿用上次的清單，`conflictsAt` 超過 30 分鐘就不列。
- 核對結果超過 30 分鐘，或項目的狀態、標題、等待條件、下一步跟核對當時（`basis`）不同，算沒核對到：右邊留白，不寫字。`basisOf` 是對外契約，改了 docs/configuration.md 要一起改。
- 列怎麼寫：右邊不重複動作、CI 過不寫、CI 失敗留紅字；空的區段不畫；核對時間在最下面，一項都沒對到就不寫。等同一句話（`waitingOn`）的項目合成一列（`mergeAlike`），Enter 逐項列標題；開著的題目用 `affectedItemIds` 收起它指到、還沒開始或停住的項目（`foldPending`），在跑的不收，也不改任何項目的狀態。`question ask --item` 因此可重複。
- 標題不截斷：兩個分頁的每一列只寫項目自己的標題，放不下就換行（`wrapTitle`），大項名稱只在 Enter 詳情（`under`）或連續同組時的暗色小標。超過 60 格的舊標題仍用 `shortName` 取第一段。「狀況」與 handoff-doc 照舊帶大項名稱（`pendingForOwner` 的 `ownTitles` 只給面板）。
- 工作線分頁的要驗收與要看一眼只留兩件，其餘按 `a` 展開；有交期、或別的項目在等的（`urgent`）一律留著。綁定正本任務時按鈕寫成 `[9] 看問題`、`[8] 先放後面`，舊的 Markdown 待決框維持原字樣。

## Handoff dispatch guard (fork)

- `hooks/handoff-dispatch.mjs` 是 fork 專用：用外部工具 `dispatch_runtime.py list --session <id> --json`（結束碼 0 沒有、3 有或不明、其餘與逾時 5 秒、輸出不對都當無法確認）擋下自動交棒（`auto-handoff.mjs` 的 `stop()`、herdr 與 Orca 啟動路徑、關舊分頁前）、`console.mjs handoff`（訪談轉執行）與 watcher 的快取交棒（`keepaliveStep` 的 `blockedOf`）。不複製 PID 判定，只複製通知文字；工具路徑由 `AUTO_HANDOFF_DISPATCH_RUNTIME` ＞ config `dispatchRuntime` 決定，沒有預設路徑，都沒設就整個功能關閉、行為與以前相同（repo 預定開源）。
- 放行規則只有外派狀態，不可接 `waitForBackground` 的延後次數或任何時限。真正要啟動接手者前先建 `.handoff-<session id>` 旗標目錄再查詢（旗標讓 dispatch.sh 拒絕新外派）；接手者啟動前失敗就移除，啟動後或結果不明保留。
- 正本任務初次與復原交棒的最後檢查在 `task-source-worker.mjs` 真正關 pane 前，以 `claim.owner.id` 查詢；存活或不明時保存 `dispatchBlocked` 並保留來源與旗標。訪談入口以宿主目前 session 為準，宿主有回報卻與歷史不一致或回報空值即拒絕；宿主本身不回報身分（Orca 的 agent 沒有 sessionId）才改用歷史記錄，歷史也空則拒絕。`create()` 的 `launchStage: "not-started"` 僅用於可證明還未呼叫宿主建立的失敗；既有不明 claim 算可能已啟動，保留旗標並列出確切 `rmdir` 指令供核對後復原。
- watcher 暫緩交棒保存 session ID；同 session 仍是 watcher prompt 時，完成通知造成的停止時間變更不清除暫緩，外派清空才送一次。真正使用者回覆或確認 session 已更換才清除。
- 測試：`isolate-env.mjs` 把 `HOME` 指到空目錄，hook 與 console 子程序才讀不到真的交棒設定（`dispatchRuntime`）；新測試用 `AUTO_HANDOFF_DISPATCH_RUNTIME` 指向假的 `dispatch_runtime.py`（`.mode` 檔決定回答）與自己的 `TMPDIR`，不碰真的標記目錄。

## Panel v2 (fork)

- 面板卡片無框與空白分隔，一般有問題兩列、無問題一列；選中 SEL＋self 左緣 `▌` 才展開完整詳情。選取與翻頁不投遞，查看問題與既有操作保持明確按鈕。
- ↑↓ 只換項目，沒有操作模式：session 分頁選中卡的詳情直接帶「查看問題」與（封存者）「取消封存」，點擊執行；任務面板的外派卡沒有動作列，看問題走待決框的 9（session 列先以鍵、再以 session id 對到分頁）。Esc／關閉依序先收圖例、再關面板；綁定任務的面板在收圖例那一步回 `{value: undefined}` 拒絕關閉。宿主沒有 pane ←／→ 事件，沿用字母 hotkey。
- 可見性依宿主回傳的 bodyRows／offset 與程式列高模型計算，不讀取終端畫格幾何。session 清單（只在沒有綁定任務時出現）共同配置固定詳情、控制列、尾頁 footer 及可見圖例高度，清單禁止 flexShrink；任務頁扣除固定詳情與控制列。只有模型內可見符號能佔動畫名額或列進圖例。測試共用 `inViewport()` 與掛載列高，不宣稱已驗真實終端裁切；測試工具的 Pane 沒有 Client，`Mounted.key()` 無法投遞 Esc。無問題的一列保留最後動態，與 ★／時間共用欄寬，選中詳情保留完整摘要。
- `console.mjs focus` 失敗或逾時（mod 的 60 秒）時保留畫面並計數；綁定任務不清空，標頭時間、任務按鍵列、控制列與專注帶顯示「更新失敗」，滿一分鐘改「~ 資料 N 分前」（最後成功到最後失敗，用 `$.clock.now()`）；未綁任務維持第 3 次才清空。回應帶 `taskReadFailed`（綁定的任務資料夾讀不到）或沒有任務卻帶 `scopeReason`（歸屬資料讀不到）也算更新失敗，不當成解除綁定。同任務版號變小的回應先丟掉，連續兩次讀到同一個較小版號才接受（任務真的被還原）；8、切題等操作完成時仍在讀的輪詢會丟掉並重讀；操作失敗會跳提示。有紀錄讀不懂時（`problems` 多於外派提醒的行數），空清單寫「尚未核實」，不寫「目前沒有」。
- 任務面板第二列鍵位提示只寫此處真的有作用的鍵，依重要度排、放不下先捨後面：工作線「↑↓ 選列 · Enter 看問題 · Esc 關面板 · 8 先放後面 · g 待辦」（Enter 看問題只在有等你處理的列、8 只在可先放後面時），待辦「↑↓ 選列 · Enter 開／合 · Esc 關面板 · t 工作線」。「等你處理」的列按 Enter（或點）＝選取該列再做 9 的動作，框下緣的「看問題 9」照舊；外派列按 Enter 只是選取。專注帶的 0 只在輸入框空著時開面板（宿主只讓空輸入框的單一數字鍵傳給專注帶按鈕），輸入框有字時 0 會打進字裡。「等你處理」框的標頭只寫總數（`等你處理 · N`），每列開頭自帶動作；Markdown 任務的「待決」框維持三組計數。
- `d` 切換密集一列清單；底部共用詳情固定高度，長內容可用上段／下段讀完。密度與首次圖例／收合狀態存 plugin `panel-v2`，不寫任務資料夾。完成分區預設收合、可展開，未核對數仍留在標題。
- 圖例只列目前可見狀態族，靜態列出影格，不消耗第四個動畫名額。底部 `l 圖例` 可點擊，`l` 切換圖例；宿主 hotkey 只接受 0–9／a–z，因此不用 `?`，不能宣稱支援真正 `?` 鍵。
- 外派卡的「分頁停了」：`stoppedAt` 只給 `run.status` 為 running、且能由欄位證明哪個分頁是分身的 run，不比對標題或名稱，也不用 `run.hostIds.pane`（那是開派者的分頁）。對法在 `task-run-worker.mjs`：executor.host 是 herdr 或 claude（dispatch 外派可能與線同名），executor.id 對到最新 receipt 的線，receipt 的任務以 `taskIdentity` 與面板綁定的資料夾相等、receipt.scope 等於 `herdrKey([socket, session, ""])`；worker 寫交接文件後，啟動收據會被只寫文件的收據（`worktree=-`）蓋掉，`readCommanderScope()` 以 `relays` 另外帶出每條線最新一張，比啟動收據新、有 session、不是總指揮自己的分頁時用它（只用來認分身，歸屬判斷不讀）；分頁號只在同一個 socket 內唯一，所以身分不在或 socket 對不上就不標。晚於 receipt 的已確認 `worker:<線>` 交棒改看 `successorPane`／`successor.id`，晚於 receipt 還沒確認的交棒表示不知道誰是分身；身分對法：任一邊有 session id 就必須兩邊都有且相等，只有兩邊都沒有 session id 時才拿 cwd 比對 receipt 的 worktree。標記還要 `hooks/handoff-background.mjs` 的 `backgroundRunning(agent.transcript)` 等於 0：還有未完成的背景 Agent／Task／Bash，或讀不到 transcript，都不標（啟動被拒的與本 session 用 TaskStop 停掉的不算未完成）。停下＝idle、done 或沒開選單的 waiting，起點取分頁 `stateStartedAt` 與 run 開始的較晚者，分頁在 run 開始前就停著的，run 滿 5 分鐘才標（新分身的收據可能還沒寫）；忙、選單、授權、異常、沒有時間都只寫外派中。讀不懂的記錄只讓標記消失，不清空 buckets。已封存的異常 session 不列進待決。畫面：一般模式詳情列開頭「分頁停了 N 分｜…」（一分鐘內「分頁剛停」），密集模式接在名稱後「 · 停了 N 分」（名稱先讓），進度條停在第一格、不維持動畫計時器。
- board 任一格 `lines/<name>/` 或 `<!-- line=<name> -->` 才明示關聯，未歸線報告另列全部數量。`lineState` 與即時 `sessionState` 分開，工作／等你／授權／異常優先於舊卡點與完成報告；卡點保留摘要，線完成附加 ✓。完成事件以實體 task＋line 身分比較，新到以 session 身分比較。task key 用實體路徑，commander 只信同 socket/session 範圍核實的存活 session id，README 只當標籤。

## Commander scope (fork)

- 修改 session 顯示或操作入口時，先使用 `skills/worktree-console/scripts/commander-scope.mjs`；ownership 資料只讀。
- 輸入：`CLAUDE_HOME/commander-registry/*.json`、`TMPDIR/claude-handoff/{spawned/*.receipt,*.handed-off}`、Herdr pane 的 cwd／存活 agent／session id。測試以 `COMMANDER_REGISTRY_DIR`、`COMMANDER_RECEIPTS_DIR` 覆寫來源；handle 比對須包含 `HERDR_SOCKET_PATH` 與 `HERDR_SESSION`，也可依 console 的 session id 解析任務。
- `readCommanderScope()` 回傳 `task`、`key`、`reason`、`notice` 與 `visible(target)`／`mutation(target)`；工作線以 `gen` 優先、mtime 次之取最新 receipt，路徑依實體祖先正規化。本任務只包含自己 pane 與最新 worktree 的存活 sessions；其他任務優先排除。
- 無任務時顯示沿用上游，但已被任務認領的 sessions 禁止操作。登記目錄本身讀不到時 `reason` 非空：看板只顯示原因、不列全機 sessions。單一壞檔逐筆處理：只有 `{task, at}` 的舊格式登記仍認領該任務 receipts、不認領 pane；能指出所屬任務的壞登記／壞 receipt 讓該任務的操作暫停（自己 pane 除外），指不出任務的壞登記讓未認領 sessions 的操作暫停；看板照常顯示並以 `notice` 一行說明。receipt 值 `-` 代表空欄位；`HERDR_SESSION` 未設定時以空字串比對。mutation 被拒回傳 `{ok:false, reason}`。每次送文字、按鍵、建立／關閉 pane、封存、移除 worktree 前，用 `checkMutation()` 重讀來源與 session 身分；不可用先前清單當授權。
- receipts 在 `TMPDIR`，重開機會清空。只有 `close --path`（`checkMutation` 帶 `closing`：關該 worktree 的分頁與移除它）在 receipts 說不出歸屬時改讀持久記錄（`worktreeRecord`）：本任務資料夾 `lines/<線>/handoff-v<N>.md` 中編號最大且有 `Worktree:` 的那份，或 `task-state.json` 工作線的 `worktree`；文件 mtime／線的 `closedAt` 早於該路徑 `.git` 建立時間的不算（同路徑重建）。其他登記過的任務的 handoff 文件任一版全文（含 `~`、巢狀路徑）或工作線也提到它、分頁的 session 登記在別的任務、任一記錄讀不到，都拒絕。送文字、開新分頁、顯示與 ownership 不讀這些記錄。
- watcher 以 task path（未綁任務為 `global`）持有鎖；takeover 只動同範圍且程序身分吻合的鎖。任務的 keepalive 與 handoff sessions／notes／events 放在各 home 的 `scopes/<scopeName(key)>/`；global 使用原路徑。快取交棒只接受同範圍 `handing` 紀錄授權的確切 session；Stop hook 仍重查來源、新 pane 與 ownership。保留上游時序、門檻與訊息。

## Presence (fork)

- 離座：`presence.mjs` 共用資料目錄（`state-dirs.mjs` 的 `dataHome`）下的 `presence.json`（`away`；舊檔的 `offline: true` 讀成離座，檔案遺失或損壞視為在座）。開關只有三個入口：擁有者打的整則訊息「離座／回座／away／back」（`presenceTrigger`，ask-panel 的 UserPromptSubmit 在模型讀到前就切，不看 askPanel 開關；「離座／回座」任何 session，「away／back」只有綁定任務的總指揮，別處是一般訊息）、面板控制列的「離座／回座」鈕（`owner away|back --json`）、`console.mjs owner away|back`（`offline`／`online` 是舊名）。「（中控台」開頭的訊息什麼都不附，「<」開頭的自動訊息只附離座規則，兩者都不切；`sendText`（`send`／`reply`）拒送開關字。`back` 也清除不交接。
- 離座時工作照跑：自動交棒照常開接班對話、續命與快取交棒照常；只有 `noHandoff`（`--no-handoff`、`owner no-handoff on`）讓自動交棒只寫說明、watcher 不送快取交棒（續命保留），手動交棒照常。離座對所有 session 拒絕 AskUserQuestion，不登記選單；每則非中控台訊息附 `awayRules` 一行；takeover 收據的第一則只貼接手那段。回座時綁定任務的總指揮（`boundTask`，不看 askPanel）拿到 `task status` 範本只貼它，題目等本人說「問我」；總指揮面板按「回座」再送 `commander-say --text back`（停下時才送，否則只提示）。
- 離座不是授權：推送、部署、合併、改設定仍等本人明確點頭。測試在 `test/presence.test.mjs`、`test/ask-panel.test.mjs`、`test/auto-handoff.test.mjs`、`test/worktree-console-keepalive.test.mjs`、`test/task-digest.test.mjs`、`test/takeover.test.mjs`、`test/commander-actions.test.mjs`、`test/worktree-console-herdr.test.mjs`（send 拒送）與面板 mod 測試。

## Takeover (fork)

- `console.mjs takeover --dir <任務> [--notes] [--name] [--launch]`（`takeover.mjs`）逐步印收據、最後一行 `takeover-receipt`，可重跑：同 session＋pane 沿用代數（換 `--name` 只改名）；代數在任務交易鎖（Markdown 任務用同一種檔案鎖 `.console/takeover.lock`，`task-store.mjs` 的 `holdFile`：擁有者程序確定不在才回收，回收在該 inode 專屬仲裁下重驗身分）內取 max(別的分頁、筆記 README、`.console/takeovers.json`)+1，本分頁已被啟動者命名成更新的號碼就沿用；寫筆記 README 也在同一把鎖內，鎖內重讀收據與 README，已有較新代數就拒寫（沿用舊收據重跑的前任也一樣）。只改沒有其他 pane 的本分頁；前任分頁只列出，絕不關閉。
- 綁定比對任務與 session id；「身分核對」要求登記檔、herdr agent session、本 session 三者一致，herdr 落後時送 `pane report-agent-session`（pane id 在前），仍不一致就失敗並印三個值，筆記 README 第 1、2 行只在核對通過後改（只改固定格式）。`--launch` 不寫收據、不改分頁與筆記，交給被啟動的 session 自己的 takeover。收據有「面板」一列：takeover 在身分核對通過後，以本分頁登記檔指向任務的最新一代接手紀錄（`commanderReceipt`，前任 resume 回舊分頁不算）把本分頁登記進 `consoles.json`（`isConsoleSession` 同樣接受，board／watcher／面板輪詢都認），最多等 `TAKEOVER_PANEL_WAIT_MS`（預設 20 秒）看本分頁的面板輪詢；`console.mjs focus` 進判斷前在 `<home>/polls/<pane>` 記時間，90 秒內有輪詢但還沒畫出也算 ok，沒有輪詢就是請擁有者 `/reload-plugins`。只有擁有者能打的列（`/rename`、`/reload-plugins`）另列在「請 <ownerName> 做」區、不算進 status；最後一行 `ok=N/M owner=K status=complete|incomplete|failed`，結束碼不變；Claude 名稱以本 session transcript 最後一筆 custom-title 判定。`takeover --locate` 只列 README `home:` 指向 cwd 的筆記候選（registry 任務與 receipts 推得的筆記資料夾）。`console.mjs identity [--sync]` 單獨核對／修復；`checkMutation` 與總指揮動作的身分拒絕訊息附三個值。
- 接手卡：收據之後印 `commanderCard`，即 `references/commander.md` 代入 `<base>` 與 `<任務>`，自訂 prompt.md 有〈中控台〉內容時附在卡末；綁定任務的總指揮不先讀 commander.md、不跑〈硬需求與啟動〉第 1–3、5、7 步。`boundConsoleText` 要接班者跑 `takeover --dir` 照收據與接手卡做（不在 Herdr 才照啟動步驟），`takeoverText` 不再另要 `task digest`（收據已印）。takeover 的說明在 `references/takeover.md`。
- 測試在 `test/takeover.test.mjs`（fake herdr 的 `pane report-agent-session`，`FAKE_HERDR_STALE_SESSION` 模擬 herdr 不跟上）。

## Rex commander (fork)

- 總指揮可以住在 Rex 分頁，worker 留在 herdr。`rex.mjs` 是唯一知道 Rex 的地方：載入時把只有 `REX_BLOCK` 的環境補成 herdr 那三個變數（`adoptRex`；handle 是 `block:<uuid>`，scope 是預設 herdr socket 與空 session），`callHost(args)` 取代所有直接 spawn herdr 的地方：`block:`／`window:` 目標由 Rex 回答，`api snapshot` 併入本 scope 登記過的 Rex 分頁，其餘原樣交給 herdr。新增 herdr 呼叫一律走 `callHost`。有 `HERDR_ENV`、`HERDR_PANE_ID` 或 `ORCA_TERMINAL_HANDLE` 時不補，herdr 與 Orca 行為不變。
- Rex 結束碼 3 才是分頁不存在；其他失敗是不明：pane 照列、`agent_status: unknown`、不帶 session，送字與動作都拒絕。
- 回合結束但背景 watcher 還在時，Rex 的主紀錄（沒有 `id` 的那筆）是 `working`、`msg` 為「1 shell still running」；`describe` 讀成 done，與 herdr 一致，否則收件匣永遠不轉交。Rex 與 herdr 分頁的語系可能不同，`processStamp` 固定以 en_US 讀 `ps` 日期，兩邊才認得同一個 watcher。
- Rex 裡的總指揮不換代，不看 `AUTO_HANDOFF_OFF`（直接打 `claude` 沒有這個變數）：`auto-handoff.mjs` 的 `rexCommander`、`commander-open`、額度接力與 context 提示都據此停用；手動交棒只寫說明。最新一代在 Rex 時，前任的 watcher 拿不到鎖（`newestInRex`）。
- 測試在 `test/rex.test.mjs`（`fake-rex.mjs`，`REX_BIN` 指過去）；`isolate-env.mjs` 清掉 `REX_*`。

## Worker inbox (fork)

- `console.mjs notify --dir <任務> --line <線> --text <訊息> [--report <路徑>] [--id]`（`task-inbox.mjs`）只把回報寫進 `<任務>/.console/inbox/<id>.json`，**從不打字進總指揮分頁**（擁有者可能正在那裡回答選單或打字；曾有一則回報落進選單的自由文字欄、蓋掉答案）。印出時附上目前判定的總指揮或找不到的原因，以及這個任務有沒有存活的 watcher（`watcher.json` 鎖的 pid 與程序身分吻合；沒有就提醒要等總指揮重新掛上）：registry 裡指向本任務、同 herdr scope、session 有值、pane 存活且 live agent session 等於登記值的成員（不含寄件人自己的 pane；worker 與前任也是成員，登記不刪）中，`.console/takeovers.json` 代數最高的那一筆（其後若有別的中控台再綁定則不採用）；沒有 takeover 時，唯一登記在 consoles.json 的成員（都沒登記就要求成員唯一）。不收呼叫者給的 pane。舊版已送進分頁的訊息（有 `submitted`）重跑只補確認：對方 transcript 出現這句（user 或 queue-operation enqueue）才標 delivered。id 預設每次新產生；只有明給 `--id`（限 `[A-Za-z0-9_-]`）才把重送當同一則。改寫訊息檔前先取得 `<id>.sending` 認領（與任務交易鎖同一個 `holdFile`），notify 與 watcher 只有持有者能改寫或標 delivered，只釋放自己的認領；認領只在持有程序確定不在時接手，不依逾時。
- 來源保護的 run 異常通知（`task-source-worker.mjs`）同樣只寫收件匣（`storeNotice`，line 為「run 異常」），不再 `agent prompt` 接手分頁；寫不進才算通知失敗（測試以 `.console/inbox` 是檔案模擬）。測試在 `test/task-m2.test.mjs`。
- watcher 每輪先看綁定任務（經 `taskIdentity`）有沒有 pending 訊息；有的話，只在自己的分頁（總指揮）herdr 狀態是 done／idle 時才轉交，working、blocked（選單或授權提示）、anomaly（herdr 有回報但讀不出狀態）就先不動、下一輪再看，訊息不丟、依 createdAt 順序（`inboxHold`；沒有自己的 pane 或 pane 上讀不到 agent 時沒有要保護的分頁，照常轉交）。真實 herdr 下總指揮開著背景 watcher、本回合已結束時是 done。草稿輸入框不在判斷內（佇列中的通知不會覆蓋草稿）。轉交時以 `claimInbox` 認領 pending 訊息（`submitted` 且總指揮 transcript 已收下的直接結案），以 `[收件匣]` 印出、flush stdout 後才 `ackInbox` 標 delivered 並結束；印前死掉時認領由下一個程序接手、訊息仍 pending；變化與未回答清單排除自己的分頁（paneKey 或 handle）；沒綁任務時自己的分頁本來就藏起來，綁定任務時才靠這個排除（`test/commander-scope.test.mjs` 以綁定總指揮在 main checkout 變異常重現）。
- 離座批次：擁有者離座時 watcher 不轉交一般訊息，直到最舊的 pending 滿 `WATCH_AWAY_DIGEST_MS`（預設 10 分鐘）才連同其後的一起轉交，前面加一行 `[離座彙整] N 則，最早 …`（`awayHold`）；有任何一則 `urgent`（`notify --urgent`；`storeNotice` 的 run 異常一律是）或 createdAt 讀不懂就立刻全部轉交；回座即恢復逐則。worker 分頁停在選單／授權／異常仍走原本的立即回報。測試在 `test/task-inbox.test.mjs`、`test/commander-scope.test.mjs`。
- auto-handoff：自動觸發（門檻或快取）時，本 session 已有成功的 `task run submit`／`report submit`（tool_result 非錯誤且含 `"revision"`）且之後沒有 Edit／Write／MultiEdit／NotebookEdit 也沒有真人訊息，就不換人、只提示（同一次交出只提示一次）；綁定任務的總指揮不適用，手動交棒照常。`waitForBackground` 開啟時交棒說明附「交棒時仍在跑的背景工作」。測試在 `test/task-inbox.test.mjs`、`test/auto-handoff-background.test.mjs`。

## Ask panel (fork)

- `hooks/ask-panel.mjs` 讓總指揮問擁有者（`ownerName`）的題自己進任務「待回答」：設定 `${AUTO_HANDOFF_HOME}/config.json` 的 `askPanel.enabled`（`enable|disable|status`，預設關）；只在 herdr pane、`consoleRoleFor` 為 bound 時動作，正本是綁定資料夾或其 README 指向的狀態資料夾（`taskIdentity`），須有 `questions`。寫入一律經 `console.mjs task question ask|answer --dir`；任何失敗放行。
- 選單（PreToolUse／PostToolUse matcher `AskUserQuestion`）：id `auq-<tool_use_id>-<i>`；登記成題目卡（`--menu`）：header＝要決定的東西的短名稱（`MENU_HEADER_HINT`）、題目全文、每個選項的 description＝後果；選項去尾端 ` (Recommended)`／（建議）／（推薦）裁 24 格，帶標記者為 `--recommend`。缺 header、header 只寫項數、有選項沒 description 或含內部編號（`menuProblems`）時 PreToolUse 拒開選單並說要補什麼，什麼都不登記。已有同題 open（正規化相等、全文包含 ≥6 字的既有題目、既有題目包含 ≥6 字的短題目，或既有來源含全文）不重登，post 改答那一題；沒登記過就補登記成已答。答案取 `tool_response.answers[題目全文]`，label 去建議標記，多選以「、」串起，自由文字照存。選單取消（沒有答案）時題目留在待回答，沒有撤回指令。
- 寬度上限讀 `task-schema.mjs` 的 `DISPLAY_LIMITS`；登記時以 `--flag=值` 把完整題目、選項、後果與建議交給 CLI（值以 - 開頭也不會被當成旗標），題目全文照存，選項另存截短版與 `optionsFull`；`--menu` 只收 `auq-` 開頭的 id。PreToolUse 登記後把該選單記進 `${AUTO_HANDOFF_HOME}/ask-panel-menus.json`，PostToolUse 收到回應才移除；沒完成（取消或失敗）的選單題在提醒裡標「選單沒有完成」，記錄一天後清掉。
- UserPromptSubmit：有 open 題就列最多 5 題與確切的 `question answer` 指令；「（中控台」或 `<` 開頭的自動訊息不提醒。訊息是「狀況」或「<線> 狀況」（含面板按鈕送的）時，先跑 `task status` 把範本附上，要總指揮原樣貼、最多補 3 行（`statusContext`）。
- Stop：`stop_hook_active`、本 session 本回合真的有題目寫進面板（本回合 Bash `question ask` 的 tool_result 印出的 id 是面板上的題目，或本回合選單任一題被 PreToolUse 登記／對到既有題；別的 session 的登記不算），或每個問句都與某題 open 題目互相包含（≥6 字，前幾輪已登記後重提）時放行；有一句是新題就擋。失敗或沒有結果的 `question ask` 與沒登記到的選單不算。PostToolUse 收到回應就先清掉選單紀錄，即使當時任務讀不到。偵測只看最後 3 段（純選項段不算數），先剝連結、URL、inline code；以 ?／？ 結尾的句子或「請你選／決定」才算，排除「要繼續嗎」（先於「請你選／決定」判斷）、未對擁有者（你／妳／`ownerName`）的等待句、下一句「因為…」自答、註明面板上已有的段落。真實紀錄（2026-10-26 兩任總指揮 42 回合）命中 11 次、白擋 1 次；只看最後一段會漏掉問題後面接建議段的真問題。
- 用字提醒（`question-wording.mjs`，只警告不拒收）：題目或選項含「上面／上一則／上述／表格／第 N 題／見 report」等回指，或以箭頭結尾沒有內容時，`task question ask` 照樣登記並在 stderr 印「提醒（照樣登記）」，選單在 PostToolUse 以 additionalContext 提醒下一題；不把 ASCII 代號當術語、不要求 `--gloss`、不計數。
- 測試在 `test/ask-panel.test.mjs`（假 registry、consoles.json 與 fork 任務，不碰真的 herdr）與 `test/question-wording.test.mjs`。

## Question card and 待決 (fork)

- `question-card.mjs` 是擁有者看到「等我的事」的唯一格式：題目卡（範本 B：【要你決定】標題：題目／現況／要選 a. 選項 — 後果／不回答的話）與待決列「<動作>｜<對象>[｜補充]」，動作只有 要選／要回答／要驗收／要看一眼，`rowProblems` 擋壞列。`question ask` 的標題以問號結尾時，待決列與四段清單只顯示標題、不接題目；選單的 header 太短，一律接題目，問號結尾也一樣。兩種在四段清單都不截成短名（`wholeTitle`），題目卡照印全文。狀況、面板待決、`pending-owner.md`（舊任務為 `pending-hannah.md`）、選單、`task handoff-doc` 都經這裡印，給擁有者看的不印內部編號（`task status --ids` 給總指揮）。
- `task question ask` 缺 `--subject`／`--situation`／每個選項的 `--consequence`／`--if-unanswered`、含內部編號，或標題以項數結尾（「結案 2 項」，`subjectProblem`；問句不擋）就 `QUESTION_INCOMPLETE`；題目全文不截（沒有 28 格上限，不再寫 `textFull`）。舊題目照印、缺的欄位寫「（沒寫，待總指揮補）」，`task sweep` 列 題目已失效（claim 已結）／題目不完整／題目放太久（3 天，找不到登記事件時不算），附 `question ask --id`／`question withdraw --id --reason`。
- `pendingForOwner`：要回答＝open 題；要驗收＝reviewer 是擁有者的待驗收小項，同一大項或同一份證據（任一 evidence）合成一列、新版取代舊版；要看一眼＝等待文字寫著等擁有者的 blocked／waiting／queued 小項（停泊不算）。面板另把開著選單或授權提示的分頁放進要看一眼，主控台讀不出在做什麼的異常分頁排在其後（靜止紅色 !，不當首要動畫）；閒置、完成、工作中、不明的分頁不列，群組名不是題目。面板標頭寫「待決 · 要回答 N · 要驗收 M · 要看一眼 K」，9 經 focus-show 印全部卡（tag「待決」）。
- 範本：`task status` 第二行一句總結；`task handoff-doc` 印待擁有者題目卡、policy.md 的「不做／不要做／常設不做」與「每次都要本人點頭」原文、在途外派、自己在做／卡住／在等／等驗收（每列 140 字內，附完整代號）、有效授權全文與排隊預覽（總指揮壓縮後要知道的事都要在裡面，可由 SessionStart hook 印出）；末行 `handoff-check` 的欄位沒動，舊格式的文件照樣核對（`test/fixtures/task-handoff/`）；`task brief [--since]` 印範本 C（第二行固定「要你：」）；takeover 收據最後印範本 D（`# 🔁 接手｜…｜接手檢查 M 項過 K 項` 與沒過的）；滾動交接附待擁有者題目卡。
- 大項名稱含日期（月-兩位數日、yyyy-mm-dd）、總指揮版號（兩位數以上的 v12，v2、v0.7.0 這類產品版號不算）或 交辦／新要求／出門前 → `GROUP_TITLE_DATED`（`--group`、`--group-title`，`--file` 不檢查）。
- 測試：`test/task-view.test.mjs`、`test/task-status.test.mjs`、`test/task-commands-records.test.mjs`、`test/task-staleness.test.mjs`、`test/ask-panel.test.mjs`、面板 mod 測試。

## Outward check (fork)

- `hooks/outward-check.mjs` 在總指揮 push 或合併 PR 後留下待結案紀錄：設定 `${AUTO_HANDOFF_HOME}/config.json` 的 `outwardCheck.enabled`（`enable|disable|status`，預設關）；條件與 ask-panel 相同（herdr pane、`consoleRoleFor` bound、`taskIdentity`、有 `task-state.json`），任何失敗放行。
- PostToolUse（matcher `Bash`）：命令含 `git push`（同段有 `--dry-run` 不算）或 `gh pr merge`／`glab mr merge`、且 `tool_response` 不是錯誤時，寫 `<task>/.console/outward/<id>.json`，`id` 為 sha256(session＋tool_use_id) 前 12 位十六進位，內容 `{id,command（前 300 字）,at,session,settled:null}`。
- `console.mjs task outward list` 列未結案動作；`task outward settle --id <id> (--item|--report|--authorization <id>|--none <理由>)` 先純讀確認引用存在，再只把 `settled` 寫回該動作檔案，不改 `task-state.json`。
- Stop：除非 `stop_hook_active`，同 session 有最後一則真人訊息（`auto-handoff.mjs` 的 `realPrompt`，背景任務通知等 `promptSource: "system"` 不算，ask-panel 共用）之後（沒有時間就用全部）的未結案動作就擋一次，列出每筆與確切 settle 指令；面板其他寫入不結案。
- 測試在 `test/outward-check.test.mjs`（假 registry、consoles.json 與 fork 任務，不碰真的 herdr）。

## Dispatch record (fork)

- `hooks/dispatch-record.mjs`（第三包，2026-11-24）：總指揮下 `TASK_ITEM=<小項 id> dispatch.sh <角色> <brief> --result <檔>` 時，PostToolUse（matcher `Bash`）自動 `task run start`（executor `dispatch:<角色>`、label 角色、`resultFile` 絕對路徑）；設定 `${AUTO_HANDOFF_HOME}/config.json` 的 `dispatchRecord.enabled`（`enable|disable|status`，預設關），條件同 outward-check（herdr pane、bound commander、`taskIdentity`、有 `task-state.json`），任何失敗放行並以 additionalContext 說一句。只讀指令列上的 `TASK_ITEM`、角色與 `--result`，不讀 brief；`dispatch.sh` 前面只能是 `VAR=值`、env／nohup／time 或 shell；`--result` 含變數、`~`、引號，或相對路徑前面有 cd 時不猜，改提醒。沒帶 `TASK_ITEM` 或 `--result` 時每個 session 提醒一次、不寫任務。
- 交件不靠 hook：`task read`（面板輪詢、digest 都會走）對有 `resultFile` 的在跑 run 呼叫 `dispatchResult`：檔案存在、修改時間不早於 run 開始前 11 分鐘（hook 在 Bash 結束後才記開始，瞬間拒絕的外派結果檔會更早寫好；前景最長 10 分鐘）、`taskItem`（外部 dispatch 工具每次寫結果檔都帶）等於 run 的小項，才以 run 的 executor 送 `run submit`（`ok` 為 success，其他狀態 failed；證據是結果檔；驗收者總指揮、下一步「核對外派結果」）。測試在 `test/dispatch-record.test.mjs`。

## Commander actions (fork)

- `commander-actions.mjs` 只接受已綁定任務、registry 指向自己 pane 且 session 身分吻合的 console；worker 與未綁定 console 不顯示按鈕，指令以繁體中文拒絕。
- `commander-ping` 沿用投遞與畫面確認，只送一次；最後模型呼叫滿 60 分鐘、狀態不明、正在執行或該 pane 有任何上游記錄時拒絕，送出前重查 `checkMutation()`。自己的每次 stop 投遞保留獨立保存，不改寫上游 kept／keptAt；明確拒送釋放保留，不明投遞保留防重送，兩者都不自動重送。快取過期後不靠重送繞過保護。
- 面板底部的總指揮列有四顆按鈕：寫交接文件（`commander-handoff`）、狀況與繼續（`commander-say --text status|continue`，只送白名單文字「狀況」「繼續」，沿用 Ping 的投遞：送前 `checkMutation`、這次停下只送一次、結果不明不重送（之後的輪詢在本 session 對話紀錄看到這句就改成已送出，`arrivedLate`）、明確拒送可再按；**不套用** Ping 的「快取已過期」拒絕（`sayBlocked` 只看這次停下是否已送出與 scope 原因），這是刻意保留：狀況與繼續是人對總指揮說話，快取冷了照送、由人承擔重讀成本）、照推薦（`commander-recommend --id <題>`，只在第一個待決題的建議剛好是它自己的選項時才出現，答案取自該題的建議、不編造，題目與送前身分重查不符就拒絕，再呼叫既有的 `task question answer --dir`）。Pin 與 Ping 沒有按鈕，`commander-pin`／`commander-ping` 指令與 watcher 邏輯照舊。
- 整理文件與清舊線：任務面板的總指揮列下面多一列兩顆，按下等於擁有者打那句話：「整理文件」送 `commander-say --text align`（內建的對齊說明），「清舊線」送 `--text tidy`（內建的收線說明）；兩句可用 config 的 `commanderTexts.align`／`.tidy` 換成自己 skill 認得的話。投遞與停用條件同狀況／繼續（`sayBlocked`）；這一列獨占，所以任務面板最小高度 46 欄 13 列、80 欄 12 列。未綁任務的 session 分頁沒有這兩顆。
- 面板驗收（第二包，含整輪驗收」）：待辦分頁選中大項時，總指揮面板才多一列按鈕：底下只有一份等擁有者驗的報告給「驗收」「退回」，多份給「整輪驗收 N 項」；按下跑 `commander-accept --id|--round`／`commander-return --id`，送前重讀任務（`task-accept.mjs` 的 `acceptable`：現行、待決、項目在待驗收且 `review.reportId` 是它、驗收者是擁有者（`ownerName`））並重查身分與 `checkMutation`，再呼叫 `task report accept|reject … --by owner --via panel`（整輪是一筆交易、全有全無；`acceptance.via` 記 panel）。整輪按鈕帶畫面上的報告清單（`--expect`），之後多出來的報告會讓這次按下失敗、不寫入；`hooks/panel-only.mjs`（PreToolUse Bash）擋下模型自己跑 `commander-accept|return` 或寫 `--via panel`，擁有者在對話說驗收照舊 `--by owner`。不打字進總指揮分頁、不加熱鍵；退回的理由寫「原因待本人在對話補」。被併入的大項在同一列寫「併入前一輪 N 項（未驗收）」。`task item close --id --evidence <commit|網址|絕對路徑>` 只給完成條件 verifier 全是 commander 的小項（建項時 `--verifier commander`），一筆交易交報告並由總指揮驗收；其他一律 `CLOSE_NEEDS_REVIEW`。測試在 `test/task-accept-close.test.mjs`、`test/commander-actions.test.mjs`、面板 mod 測試。
- 對話改名：啟動新 session 的路徑（handoff branch／relay、`commander-open`、herdr 自動交棒）都帶 `claude -n <名稱>`；接手名稱與啟動名稱不同（手開的 session、代數或格式不同）時，`takeover` 在本分頁面板有在輪詢時寫 `<console home>/renames/<session>.json`，`worktree-console-focus.tsx` 在主 agent 的 `turn.complete` 讀取、刪檔、不 await 地跑 `$.command.run({ command: "rename" })`（hook 內 await 會被拒）；每次 takeover 先刪掉同 session 留下的舊改名請求；收據附「沒改成就打 /rename」直到真實分頁驗證過。mod 沒在輪詢才印「請 <ownerName> 做：/rename」。測試在 `test/takeover.test.mjs`、面板 mod 測試。
- `console.mjs close-pane --pane <id>`：`close-pane.mjs` 的 `closeRefusal` 依序要求綁定任務、呼叫者是 `.console/takeovers.json` 最新一代總指揮、目標不是它的分頁、分頁還在（不在就算已關）、`rawAgent` 不論 agent 種類都是 idle／done（沒有 agent 時畫面末行是 shell 提示字元）、Claude 再看 `agentOf` 狀態、對話紀錄裡沒有還在跑的子代理（`backgroundItems` 中紀錄檔 15 分鐘內有更新的；有就拒絕「分頁還有子代理在跑（N 個）；等它跑完」，背景 Bash（例如預覽伺服器）、讀不到或沒有 transcript 都不擋）、`checkMutation` 認定屬本任務、沒有執行中的 run 落在這個分頁（用 `workerSessionFinder`、該線 receipt 或已確認交棒的 successor 定位；定位不到的 run 不擋關閉，由成功那行以「有 N 筆執行中的 run 找不到分頁（可能就是這個分頁的）」列名）；只呼叫 `closeTab`，不碰 worktree。任務狀態寬鬆讀（不驗 schema，只看 runs、claims），沒有狀態檔當作沒有 run。存在的目的是讓 `Bash(node …/console.mjs close-pane:*)` 一條規則就能放行，不必放行 `herdr pane close`。測試在 `test/close-pane.test.mjs`。
- `commander-open --dir <任務>` 開在該任務總指揮所在的工作區：呼叫者自己綁著該任務（開下一任、額度接力）就照舊開在呼叫者旁邊與 cwd；否則登記檔綁該任務、登記成中控台（consoles.json）且還活著的分頁（worker 與前任不算）＞ 筆記 README 第 1 行 `herdr <pane>` 的分頁或它的工作區；都沒有才用呼叫者的工作區，指到的分頁與工作區都不在就拒絕。沒給 `--notes` 時用 README 指向該狀態的筆記資料夾；名稱照舊取筆記 README 的「任務：」，代數接 README 的「總指揮 v<N>」與開著的分頁取大者＋1，cwd 取 README `home:`。測試在 `test/commander-open.test.mjs`。
- 開下一任（按鈕與 `commander-next` 指令已拿掉，只剩額度接力走這條路徑）：在本任停下時（同 `blocked`）以 `handoffFolder`＋`latestHandoff` 取正式（handoff-v 最大）與滾動交接 mtime 較新的那份，背景啟動 `console.mjs commander-open --dir <任務> [--notes <筆記>] --handoff <檔>`（面板指令 60 秒上限不夠等新分頁），輸出寫到 scope 的 `commander-next.log`；狀態依記錄判開啟中／已開（`terminal:`）／失敗（`commander-open 失敗`），開啟中與成功後 10 分鐘內停用。本任不關、不打字進任何分頁；`--handoff` 讓接手指令先讀該文件。測試在 `test/commander-actions.test.mjs`、`test/commander-open.test.mjs`、面板 mod 測試。
- 額度接力（`limit-relay.mjs`）：focus 輪詢讀本總指揮 transcript 最後一次額度停下（system 列 `Usage limit reached[ again] · set to continue|continuing automatically at <h>[:mm]am|pm`，或 `error: rate_limit` 的 `hit your 5-hour|session limit · resets …`），時刻取該列之後最近的本地鐘點；重置時刻之後有真的 assistant 回話，或其後有 `Automatic continue cancelled` 就不算（重置前用寬限額度回背景通知的那輪不算接上）。重置後 3 分鐘到 2 小時內、`nextBlocked` 為空、本 session＋分頁＋herdr socket／scope 是任務 `.console/takeovers.json` 最新一代（沒有紀錄時不檢查；被接走的前任與紀錄讀不懂時不開）、停下後沒有手動開過，就走「開下一任」同一路徑（`next.auto: "limit"`，面板寫「額度重置後自動開下一任」）。嘗試記在 `relay`（`{resetAt, tries, at, log}`，session id 換了也保留）：開啟中或已開就不再開，失敗（同步或 log 寫失敗）隔 5 分鐘再試、最多 3 次；停下後手動開成功（開啟中／已開）也算。外部的快取保護 hook 若放行 Claude Code 額度重置後的自動續跑，只有現任總指揮（最新一代接手紀錄）且本分頁面板 90 秒內有輪詢（`polls/<pane>`）時擋下交給這裡。總指揮動作鎖以寫好 pid 的暫存檔 link 成鎖，不會留空檔；舊版留下的空鎖滿 1 分鐘即回收。測試在 `test/limit-relay.test.mjs`（虛構對話的重播）與 `test/commander-actions.test.mjs`。
- 總指揮不自動換代：三條開總指揮的路徑（herdr 自動／手動交棒、`commander-open`、`takeover --launch`）共用 `COMMANDER_SUCCESSOR_ARGS`，以 `--settings` 帶 `CLAUDE_CODE_AUTO_COMPACT_WINDOW=300000` 與 `AUTO_HANDOFF_OFF=1`；worker 接手者不帶。帶著它的 session 不因門檻、快取到期或額度重置換代（額度接力 `poll` 不開下一任，由它自己續跑），手動交棒照常。測試的 `isolate-env.mjs` 會清掉這個變數。
- 5 小時額度（`quota.mjs`）：讀 statusline 寫的 `claude-rate-limits.json`（`RELAY_ROOST_RATE_LIMITS`／`WORKTREE_CONSOLE_RATE_LIMITS` ＞ config 的 `rateLimitsFile`，沒有預設路徑；`isolate-env.mjs` 清掉這兩個變數），15 分鐘內的讀數 `five_hour` ≥85% 時 focus 帶 `quota`，面板控制列多一行「5 小時額度已用 N%：暫停開新 worker」；`console.mjs open`／`start` 與 `task run launch`／`run start --launch` 拒絕，`--over-quota` 才放行。都沒設或沒有快照檔時完全不變。測試在 `test/quota.test.mjs`。
- `commander-pin on|off` 在 keepalive 旁的 scope state 保存旗標；既有 focus 輪詢在停下滿 KEEPALIVE_AFTER_MS 時每個 stop 最多送一次 Ping，不另建 timer／process。上游保溫與交棒優先；共享投遞鎖防止並送，Pin 不延後自動交棒。
- `commander-handoff` 只請本 session 寫 `<task>/handoff-v<N>.md`（最大編號加一），交代現況、下一步與待釐清問題。`commander-status` 與 focus 狀態僅在該確切文件存在且 mtime > sentAt 時確認成功；三種操作均不建立或關閉 pane、不開新 session、不接力。
- handoff 在投遞前保存 `{path, sentAt}`，投遞未確認仍保留確切文件防護；精確文件確認為 confirmed，十五分鐘未產檔為 failed（未寫出），按鈕可要求新的編號，不重用未產檔的舊路徑。程序中斷的送出中在下一次 status／poll 持鎖時轉 uncertain（結果不明），不重送；新文件確認或較新的權威狀態清除 UI 舊失敗。
- watcher 所有 keepalive 的讀取後寫回，包括 handoff events，均持同一投遞鎖；保留上游時序、門檻與訊息。


## Task board (fork)

- 看板資料（board 與 Focus 的 `taskBoard`）不帶原始 timeline，只帶畫面用的 `timelineRows`；`taskBoardModel` 對 timeline 只掃一遍建「每項最後事件」索引，item／report／line 查詢一律用 Map，不在逐項迴圈裡線性搜尋（一個 745 項、5694 事件的任務曾因此 171 秒）。
- 讀取路徑生成 board／pending-owner（舊任務的 pending-hannah 照用）／decisions 與 `.console/events.json` 時內容相同不重寫，標頭 generatedAt 取正本 updatedAt；遺失或損壞照常補寫。
- 有 `task-state.json` 時，board／todos／Focus 先以對應核心或 fork executor 補收，再由 `taskStateView` 消費同 revision 的 tree、reports、pending 與 committed timeline。正本模式不解析生成 Markdown、不靠標題雜湊或 mtime 判 done；report ID 為核對入口，ack 不代替 accept，歷史報告不占目前 ★。unknown／interrupted 與下一步分列首屏。以下 Markdown-only 規則只供尚未遷移的任務，M4／M5 切換後清退。
- `task-board.mjs` 讀取任務的 README.md、board.md、pending-owner.md（缺少時讀 pending-hannah.md）與 lines/*/report*.md，輸出原文欄位、巢狀待辦、最新報告與新鮮度；缺少檔案回傳空值，壞表格附繁體中文 problems。
- 寫入只限任務內實體 `.console/`：`acked.json` 保存報告相對路徑與內容 SHA-256；`live-state.json` 保存機械事實、observedAt 與同值首次觀察的 changedAt。以暫存檔加 rename 原子替換，board.md 判斷欄仍由總指揮維護。
- `console.mjs task-ack <lines/工作線/report.md>` 由 readCommanderScope 解析任務，拒絕無任務及越界路徑；最新報告雜湊不同即為未核對，核對後重寫會再次出現。
- 保留使用者所有檔案；不刪除任務、工作線、報告或其他使用者資料，只清除本次寫入建立的暫存檔。
- 有任務的 `board` 用 `task-view.mjs`：首屏顯示任務、worker 數（看板一小時以上沒改時註明幾時前改）、前三項待決定，再來是 ★ 未核對數與未歸線報告（可直接 task-ack）。依等你、等待授權、卡住、異常、工作中、閒置、未連、不明、完成／已交接排序；卡點寫明等擁有者（名字取自 config 的 `ownerName`，預設「使用者」：`<名>（`、`<名> 試用／決定…`、`等 <名>`、`pending-owner`／`pending-hannah`）才歸等你，只提到對方的歸卡住。session 先依 receipt 歸線，再以 worktree 實體路徑備援；console 自己不成卡片，本視窗顯示它所在的列名，否則「總指揮」。時間是距狀態變化。每次只用已載入事實（handle、alive、狀態、報告雜湊；不額外跑 git）刷新 `.console/live-state.json`（正本任務沒有機械事實、不寫），無任務維持上游輸出。
- 專注側欄在 `focus.taskBoard` 存在時只有「工作線」（t）與「待辦」（g）兩分頁（decisions 10-07：待決／全部／封存／閒置分頁移除），分頁列是牆面樣式：選中分頁以 │ 與 ⋄ 圍住、下緣 ┘ └ 開口，未選分頁保留同寬空格不跳動；熱鍵掛在隱藏按鈕上，標籤不畫 `t:`。開面板預設顯示工作線；卡片只讀、完成分區收合，沿用文字看板順序與共用主題。工作線只有 `╭ ⋄ 待決 · N` 框與一個「外派」區段（進行中與會話兩區已拿掉，外派標停了多久」，圖例只列這兩個分頁畫得出的符號）、區段標題是「⋄ 字樣 ╌╌╌」；數字粗、標籤淡（待決 · N、n/m 項、已完成 N 項、時間線 · N、還有 N 項）。項目樹整棵放在最急成員的狀態分區（待回答＞受阻＞待驗收＞進行＞待辦／停泊），子項以累積的 ├─／╰─ 跟在父項下、各自保留狀態符號，群組顯示整棵樹的最急狀態。待辦分頁照 round15-todo-spec §2–§4：摘要列、樹（完成子項收起只留 ✶、超過四項留需要處理的再補到三項並列「還有 N 項」）、「已完成 N 項」與「時間線 · N」（預設展開、最近 20 筆）；不加動畫。`console.mjs focus` 僅在已綁定且任務資料夾可讀時攜帶 JSON-safe `taskBoard`，與 `board` 共用模型建構及 live-state 新鮮度；無任務維持原分頁。動畫可見性與首要身分沿用上方「Theme and status icon (fork)」規則，切走、關閉或停用專注模式時停止。

## Proxy acceptance (fork)

- 總指揮代驗：`report accept --id <報告> --by commander --via proxy --authorization <授權>` 只收驗收者是擁有者的目前待驗報告，授權須 active、未過期、`scope` 為 `proxy-accept`（`authorization record … --scope proxy-accept`）；哪些報告「只有文字」由總指揮照 policy 判斷，程式不猜。紀錄寫 `acceptance.by: 總指揮`、`via: proxy`、`authorizationId`、`note: 代驗`，絕不寫成擁有者；一次一份，不接 `--round`。`task status` 在「等你」之後列「總指揮代驗（N）」（近 3 天，名稱＋報告連結），擁有者說「重開 <名稱>」推翻。測試在 `test/task-proxy-accept.test.mjs`。

## Status view (fork)

- `console.mjs task status [--line <線>]`（`task-status.mjs`）：純讀 `readTask`（不走會補收 run 結果的 read），第一行固定 `# 📍 狀況｜<任務>｜MM-DD HH:MM`（單線為 `# 📍 <線> 狀況｜MM-DD HH:MM`），段落順序固定：等你（永不截：要你回答、要你驗收、其他寫著等你的）→ 在跑 → 總指揮待核對 → 卡住／過期 → 排隊前 5 → 面板要整理的；名稱在前、代號前 8 碼在後的（）、用 *Full 全文、名稱對照展開代號、證據是 obsidian:// 連結（相對路徑接在 `handoffFolder` 筆記資料夾）。`--line` 認登記線（id、label、唯一 id 前綴），也認外派執行者名稱與報告所在的 `lines/<名稱>/`；worker 分頁取開分身回條（run 的 hostIds 是開派者的分頁，不用）。golden 在 `test/fixtures/task-status/`，測試在 `test/task-status.test.mjs`。

## Staleness (fork)

- `task-staleness.mjs` 是過時判斷的唯一來源，只讀欄位、不解析文字：`itemTouchedAt`（看板的「幾時前」也用它）從 committed events 推每項最後被動到的時間；`staleItems` 依序分六類（空大項、同一成果已結、待驗收已過期、回頭日已過、自己做卻停著、排隊太久；門檻 `STALE_LIMITS`）。「同一成果已結」（`sameOutput`，「看欄位不看字」的明示例外）只看兩邊報告的證據欄位：未完成、未停泊、沒有在跑 run、沒被 open question 點名的小項，其報告證據引用的 commit SHA、`branch <名稱>`、報告路徑（從 `lines/` 起比對，絕對與相對路徑視為同一份）與某個已完成小項的報告證據相同就列；下一步與來源文字不比（接續工作常寫同一個 commit）；開頭等於任務內任何 id 的十六進位不算 commit；三個以上已完成小項都引用的 ref 是共用習慣不算。附 `item cancel`，證據是 commit 或絕對路徑、項目不在待驗收、完成條件全是總指揮驗的才另給 `item close`；只列不關。報告之間沒有「取代」欄位（工作線與報告資料夾在實際任務裡是桶子），所以不猜「已有新版」，新一輪由 `--continues` 明講；「回頭日已過」：未停泊、未完成小項的 `revisitAt` 已過；有 open question 指名、或有在跑 run 的項目不算。`task digest` 的 alerts 只印一行 `[過時] … → task sweep`，只有過期待驗收不再另印「[到期]」；`task sweep [--class]` 只讀、逐項印處置指令；takeover 的「過時項目」列只數本代接手紀錄之前最後被動到、且不是「排隊太久」的過時項目（排隊太久只留在 digest 與 sweep）。測試在 `test/task-staleness.test.mjs`、`test/takeover.test.mjs`。
- 舊一輪讓位：`task item supersede`（預覽／`--yes`）與 `--continues`；併入只看 `status:review`＋待決的 `review.reportId`，有在跑 run 的一律搬過去，其餘搬過去；併入＝取消並記 `merged`，絕不算擁有者驗收。外派狀態：`run launch` 拒絕沒帶 runner 的 run（`LAUNCH_REQUIRED`）；`runLiveness` 只看 run 欄位、執行者本人在 `observedAt ?? startedAt` 之後的事件與 pane 是否還在，面板寫外派中／無分頁／查不到。名稱只有一張表：筆記資料夾的 `names.md`，README 的「## 名稱對照」只補 names.md 沒有的代號（`task-names.mjs`），顯示成「名稱（代號）」，表外的 `!123`／`ABC-123` 只在寫入時提醒。測試在 `test/task-supersede.test.mjs`、`test/task-runs-liveness.test.mjs`、`test/task-names.test.mjs`。
- watcher 逾時時 `watchVerdict`（`watch-rearm.mjs`）判定能否停：執行分頁已不在、或分頁上 agent session 的狀態＋起始時間與上一次逾時相同（沒有 agent 的 runner 分頁與總指揮自己的分頁只看在不在；讀不到任務時不覆寫）（存在 scope 的 `watch-runs.json`）的 run 不算在動，列進 idle-stop 要求當輪 abort／submit；只等擁有者驗收的回報不擋停止。測試在 `test/watch-rearm.test.mjs`。

## Batch writes and cited sources (fork)

- `console.mjs task batch --file <ops.json|-> [--id]`：內容是 `[{op, ...旗標}]`，每筆用單筆指令同一條旗標路徑（`flagCommand`）組資料；`task-store.mjs` 的 `commitTaskBatch` 在同一把鎖內依序套用、每筆各記一個事件與 revision（時間線、過時判斷、handoff-doc 都讀逐筆事件），每筆後驗證，最後只寫一次正本；任一筆失敗整批不寫，輸出指出第幾筆與 code。`"$N"` 代表第 N 筆建立的 id；同 `--id` 重送比對清單雜湊後 replay。只收 `BATCH_COMMANDS`（一般紀錄寫入）；預覽、`run launch`、`claim reconcile`、交棒仍單筆，`via: panel` 拒收（面板驗收只能由按鈕寫）。單筆寫入原本就只印一行短 JSON，沒改。
- `--source-ref [<session>:]<last|last-N|~片段|uuid>`（`owner-source.mjs`）取代 `--source`：從 `CLAUDE_PROJECTS_DIR`／封存 transcripts 讀擁有者打的訊息（origin human、非 sidechain／meta／system、非 `<` 開頭自動訊息、非中控台轉送）或其選單回答（`toolUseResult.answers`），全文存進 sourceRef，輸出只回前 40 字；uuid 指到其他列回 `SOURCE_NOT_HUMAN`。session 省略用 `CLAUDE_CODE_SESSION_ID`。測試在 `test/task-batch.test.mjs`、`test/owner-source.test.mjs`。

## Decisions name their item (fork)

- 擁有者交代的事要有項目去做，不能只記成決策：`decision record` 的 sourceRef 指名擁有者（`ownerName`／`owner`） 或以 `question:` 開頭時，`--item`（可重複、批次可用 `"$N"`）、`--sequence`、`--no-work "<理由>"` 三選一，否則 `DECISION_UNLINKED` 不寫入，訊息附可照抄的指令。`question answer --decision` 沒給就接該題的 `affectedItemIds`；面板「照推薦」與 `hooks/ask-panel.mjs` 不帶 `--decision`，不受影響。舊決策不回頭檢查。
- 併入要搬完成條件：合併常見的寫法是手寫 `item cancel --reason 併入…`，條件只剩在下一步、驗收後就消失，所以 `item cancel --into <小項>`、`item supersede`、`--continues` 都經 `moveCriteria`。不加 specRevision（加了會讓接手者在跑的外派交件變成歷史），所以待驗收的目標改為拒絕。`mergeReminders` 認「併入／併進」字樣只印提醒，不擋、不決定任何事。
- 測試在 `test/task-decision-link.test.mjs`、`test/task-supersede.test.mjs`、`test/task-handoff-check.test.mjs`。

## Task CLI help and lock (fork)

- `console.mjs task --help`（或 `task help`、任一 `task …` 帶 `-h`）在找任務之前印 `task-help.mjs` 的指令表，未綁定也可用。
- 交易鎖只在持有者確認存活（「另一個交易仍在執行」）時重試，共 3 次、間隔 `TASK_LOCK_RETRY_MS`（預設 500ms）；身分不明、回收競爭等其他 LOCKED 立即失敗。重試不改 commandId 與 revision 檢查。測試在 `test/task-help-lock.test.mjs`。
- 小項一定在大項底下：`item add`／`run start --new-item` 沒有 `--parent`／`--group-title`、`item move` 把小項移到根層，一律 `GROUP_REQUIRED` 不寫入；fork 在 `applyTyped`，精簡版在 `executeCoreOrRename`，旗標、`--file` 都擋。回答題目建立的小項放進該題項目所屬大項，否則放進唯一的「未分組」大項（接在最後），不失敗。`task item regroup` 一次性搬移舊的根層未完成小項（工作線 → 未分組，不讀標題，預設只預覽，`--yes` 才寫，完成與取消不動）。不靠標題規則。測試在 `test/task-commands-records.test.mjs`。
- `console.mjs task archive [--yes]`（`task-archive.mjs`，2026-11-27）讓正本變小：預設只預覽（目前大小、會搬走幾題／幾筆、搬走後估計大小、封存檔名，仍超過 1 MB 時列出留下的大宗），`--yes` 才寫。只搬已結案滿 24 小時、正本其他地方（任何欄位或其他題目的子字串）都沒提到的題目，以及讀取路徑用不到的事件；保留每個項目與報告最後一筆非 ack 事件（`itemTouchedAt`）、最新 200 筆與 24 小時內的事件、最新 50 筆時間線動詞事件、commandId 指向未結束 run 或未結案 claim 的事件、未結束 run 的 executor 最新事件、task archive／upgrade／slim 紀錄。看板模型、待辦、digest、sweep 輸出不變，只有 board.md 的完整時間線與 Focus「時間線 · N」總數變少。先以 link 建立 `history/archive-<日期>-r<revision>.json`（同名不覆寫，改加 `-2`），再走一般交易提交並記 `task archive` 事件（數量與檔名）；提交失敗後重跑依 id 去重、不重寫。回答已封存的題目回 `QUESTION_ARCHIVED` 並指出檔案（也認 11-11 一次性瘦身的舊格式）。測試在 `test/task-archive.test.mjs`。

## Task home (fork)

- 任務模式明確啟用：fork 設定用 `${RELAY_ROOST_HOME:-~/.config/relay-roost}/fork-task-mode.json`；任務位置依序為 `WORKTREE_CONSOLE_TASKS_DIR`、fork 設定的 `tasksDir`、設定目錄內的 `fork-tasks/`。缺少 fork 設定時只原文複製一次含 boolean `enabled` 的舊 `task-mode.json`，共用檔不修改或刪除，PR #6 格式略過。`task-bind` 接受含 board.md 的既有資料夾。失效綁定首屏只列原因與重新綁定，不回退全機清單。
- herdr 綁定只原子替換本 pane 的 registry 檔案；檔名為 Python `json.dumps([socket_path, session, handle])` 的 UTF-8 SHA-256（ensure_ascii、逗號加空白），沿用 Commander schema。解除綁定只移除自己的登記。
- `task-archive` 先預覽 sessions、工作線、未核對報告與 dirty worktrees；有其他存活 session 或工作樹不乾淨／無法確認時拒絕。`--yes` 才將預設位置內任務搬至 archive；外部資料夾只解除綁定。確認前重新讀 sessions 與 worktrees 再判一次。只核對本任務的 receipts。封存時其他分頁指向本任務的登記移至 registry/history，刪除本任務 scope 下可重建的 keepalive、handoff sessions／events 與 live-state；保留交棒 notes、核對、筆記、報告與 worktrees。
- `task-gc` 預設預覽；`--yes` 將不存在任務、同 herdr scope 已離線且 session 檔逾七天、或舊格式登記移至 registry/history。無法確認的資料保留；永不刪除使用者文件。

## Task todos (fork)

- 正本模式使用 item／attempt ID，`task-todos --json` 回傳 `{taskId, revision, title, tree, timeline, reports, pending}`；Focus 靜態 ⍚ 待驗收、完成分區收合，時間線在待辦分頁。重開按 taskId＋itemId＋attemptId 去重一次新到，核對與舊報告不重播。Herdr 下未帶 `--dir` 的 task／todos 只用本 pane 的 registry 綁定：未綁定拒絕；綁 Markdown 任務時 todos 走舊 parser、typed commands 拒絕；永不退回全域選取。Herdr 的 `task-new` 與每種寫法的 `task-bind`（含 `--`、`--json`）只替換本 pane 登記、不改全域 task-mode 選取，其他選項明確拒絕。無宿主的核心入口保持不依賴 commander。完成分區 ★ 由 `taskBoardModel` 的 `section.stars` 決定（未核對報告數；舊 Markdown 路徑依報告去重），board 與 Focus 只讀這個欄位。
- `task-todos.mjs` 只讀 `board.md` 的 `## 待辦`（可附括號）；有序主項與巢狀 bullets 保留原順序。
- 首行可放 `<!-- todo id=<slug> status=<todo|doing|waiting|blocked|done|dropped> line=<name> -->`，各鍵可省略；缺狀態為 unset，不由 session 或文字猜測。
- 無 id 的身分以父項身分與 NFC 正規化標題共同雜湊；重新排序不變，改名會變。同層重名保留全部，第二項起加確定性後綴與 `ambiguous: true`，文字附 ` (?)`，JSON 同樣揭露歧義；line 對應未核對報告才標 ★。
- `console.mjs task-todos [--expand] [--json] [--columns N]` 讀已綁定任務；不顯示大／小標籤，JSON 不含 size。有子項預設收合，自己或後代 waiting／blocked／★ 則展開；`--expand` 展開全部，但 done 永遠收合。深層分支保留父層 │ 與 ├─／╰─，窄版仍保留狀態與 ★，不改既有票務 `todo`。

## Auto-handoff (fork)

- 任務交棒先以 `beginSourceHandoff` 判來源角色：工作線回條或該線交棒鏈 → `worker:<線名>`，綁定本任務 → `commander`，都不是就拒絕；委任範圍只授權操作、不代表總指揮。規則在 `skills/worktree-console/references/task-state-format.md` 的 M2 段，測試在 `test/handoff-claim-role.test.mjs`。
- 交棒失敗修正：送達檢查（`received`、`commander-open`）用 `task-claims.mjs` 的 `deliveredInstruction`，認貼上包裝（`\n\n<pasted_content …>`）與後面接著打的字；送達檢查漏掉時 `confirmLateClaim` 以接手者 transcript 自動 `claim reconcile --confirm`（交棒被擋時與 takeover）。`handoffRole` 的 `commander` 要求任務有接手紀錄時是最新一代，或在其後請求的總指揮鏈最新 claim 的接手者（`commanderHere`；讀不懂接手紀錄不算），只寫文件的回條（`worktree=-`）在該線最新回條是它時也認線（`receiptLine`）；接手者交棒前先 `confirmOwnArrival`。Stop hook 只對沒綁定本任務、也對不上線的來源不認領 claim、同資料夾自己交棒（`unclaimedSource`）；綁定但不是現任總指揮的照樣拒絕，不降級。每次失敗或結果未確認都追加到 scope 的 `handoff-failures.jsonl`（事件檔仍每 session 一筆、24 小時清掉）。測試在 `test/handoff-claim-role.test.mjs`、`test/commander-open.test.mjs`（fake herdr 的 `FAKE_HERDR_PASTE_PROMPT`）。
- 未決 claim 不再默默擋交棒：`task-handoff.mjs` 的 `beginTaskHandoff` 遇到別人留下的未決 claim 時，若來源是通過 `provenCommander` 的現任總指揮、且 `vacantReason` 成立（claim 記的 herdr socket／scope 與現在相同、請求滿 30 分鐘、目的 pane（或 launchLabel）不在快照、記錄的 successor session 不在任何 pane），就以 `voidVacantClaim` 作廢（鎖內比對 phase／successor／目的 pane 沒變）；現任總指揮自己就跑在該 claim 的目的 pane 且請求已過 30 分鐘時改以 `confirmBySuccessor` 確認（`lapsed`／`reason` 為「目的分頁已不在，自動作廢」）並接下一代（`supersedes`）；否則：總指揮鏈的 claim 不問擁有者，失敗訊息附 `commanderClaimVoid` 的作廢指令（authorization record `--scope <claim id>`＋`claim reconcile --void`），請求未滿 30 分鐘（`settling`）只說等確認、不給作廢指令；工作線鏈照舊以 `fileClaimQuestion` 登記一題待決（id `claim-<claim 前 12 碼>`，來源附同樣指令，同 id 不重登），失敗訊息附題號。takeover 收據的「未確認交棒」列：身分核對通過且本代是最新接手紀錄才處理總指揮鏈（工作線鏈等自己失效），接到本分頁或 30 分鐘內的 claim 只附註不算，剩下 N 筆就列 claim：總指揮鏈附作廢指令、工作線鏈附題號，status 不算完成（作廢前照舊擋交棒）。測試在 `test/handoff-claim-role.test.mjs`、`test/takeover.test.mjs`。
- 滾動交接（`hooks/handoff-rolling.mjs`）：Stop hook 對綁定任務的總指揮（herdr、`consoleRoleFor` bound）每回合重寫 `handoff-rolling.md`，不經模型、不輸出任何訊息；位置是 `handoffFolder`：README 指向本任務狀態的筆記資料夾（多個取 handoff-v 最大者），沒有就綁定資料夾。內容：任務 revision、擁有者最後一句原話（含排隊的 queue-operation）、未結束的背景工作、最後 3 則對話、git status。失敗只寫 stderr。測試在 `test/handoff-rolling.test.mjs`。
- `claim reconcile --confirm` 的 transcript 證據先拆掉 `<pasted_content id=…>…</pasted_content id=…>` 包裝再比對（長的接手指令會以貼上內容送達；測試在 `test/task-claim-reconcile.test.mjs`）。
- 工作線交棒沒人接（沒記 successor 滿 6 小時）或線已關時，讀取路徑自動作廢、不需授權（`lapsedWorkerClaim`，測試在 `test/task-claim-reconcile.test.mjs`）；其餘未決 claim 只能用 `task claim reconcile` 收：`--confirm` 以接手者 transcript 為證（目的 pane 不在也可），`--void` 要指名該 claim 的授權；void 後下一代須通過現任證明並記 `supersedes`。規則同在 M2 段，測試在 `test/task-claim-reconcile.test.mjs`。
- herdr 交棒的新分頁開在舊 pane 自己的資料夾（snapshot 的 `foreground_cwd || cwd`，與 `continuation()` 比對的同一個值），讀不到才用 hook 的 `input.cwd`：Bash 的 `cd` 會讓 `input.cwd` 漂走。Orca 路徑未改。測試在 `test/handoff-claim-role.test.mjs`。
- herdr 自動／手動交棒沿用舊 transcript 最後一筆本 session 的 `custom-title.customTitle`，缺少時讀舊 tab label，最後用「交棒接手」。尾端 `v<N>` 升一版，無版本加 ` v2`；先移除尾端 `（已交接）`，其餘文字保留。
- 新 Claude 以 `-n` 命名；接手確認與全部來源／目的端範圍核對通過後，新 tab 用相同名稱、舊 tab 標為 `（已交接）`。舊 tab label 與改名目標由新鮮 snapshot 解析 pane 所屬 tab，不信任 `HERDR_TAB_ID`；每次改名前重新解析，只有沒有其他 pane 的專屬 tab 才改名。無法核實、共用 tab 或命名失敗只記入交棒 event 的 `namingErrors`，照常交棒。Orca 路徑暫維持原行為。
- 三個選填設定（`hooks/handoff-config.mjs`，上游檔只留呼叫點）：`claudeArgs`／`AUTO_HANDOFF_CLAUDE_ARGS` 加進新 `claude` 的啟動參數；`afterNote` 在說明與附錄寫完後執行並可改接手指令裡的說明路徑，任何失敗退回原路徑且只記 event（`afterNote.outcome`），不擋交棒；`noteInstructions` 接在要求寫說明的那段話後。全不設時 argv、路徑、文字與加入前逐字相同；`skills/handoff/SKILL.md` 有完整說明。測試在 `test/auto-handoff-config.test.mjs`。
- 選填 `effortFromNote`／`AUTO_HANDOFF_EFFORT_FROM_NOTE`（邏輯在 `hooks/handoff-config.mjs`）：值是預設 effort；非總指揮的接手者帶 `--effort`，取最終說明的第一行 `Effort:`，無效或缺少時用預設值，並取代 `claudeArgs` 裡的 `--effort`；綁定任務的總指揮維持 `COMMANDER_SUCCESSOR_ARGS`，不改 `claudeArgs`、不記 event。其他接手者 event 記 `effort`／`effortIgnored`。不設時 argv 逐字不變。測試在 `test/auto-handoff-config.test.mjs`。
- context 門檻是 `min(ratio × 視窗, cap)`（`handoffLimit`，`cap` 預設 250,000 tokens，監看不擋換手」）；用量提示與交棒說明寫出門檻 tokens。
- `hooks/handoff-guard.mjs`：本 session 已手動 relay（Bash 跑 `spawn-handoff.sh relay` 且結果有 `handoff-receipt mode=relay`，或 `<session>.handed-off` 不是 `mode=doc`）時，門檻與快取觸發只提示一次、不再開接班對話；非手動交棒在說明寫完後，5 小時額度 ≥85%（`tightQuota`）就先不開接班對話（event `held: "quota"`，只提示一次），交棒維持 pending，額度回落後下一次停下照常開。擋下時若來源是帶著 run 的 worker，回給它「run 仍由你負責、繼續做」並寫一則急件進總指揮收件匣（`ownedRun`、`reportHeldRun`）。測試在 `test/auto-handoff.test.mjs`。
- 選填 `waitForBackground`／`AUTO_HANDOFF_WAIT_FOR_BACKGROUND`（邏輯在 `hooks/handoff-background.mjs`）：只對 context 門檻觸發，本 session 還有背景 Agent／Task／Bash（沒有終態 `<task-notification>`；Bash 要帶 `run_in_background`，子代理帶不帶都算，沒帶的由啟動結果的非同步啟動標記辨認）（指令含 `watch.mjs` 的監看不算）時延後，連續 `waitForBackgroundMax`（預設 20）次後放行；紀錄檔 15 分鐘內有更新的子代理會擋住交棒且不計次。交棒說明列出每個中斷子代理的紀錄檔。event 記 `deferred`／`background`／`deferrals`／`liveAgents`／`backgroundWait`。不設時行為不變。測試在 `test/auto-handoff-background.test.mjs`。

## Cleanup (fork)

- `console.mjs task-clean`（`task-clean.mjs`、`task-clean-cli.mjs`）預設只預覽。掃描對象是筆記資料夾的 `lines/<資料夾>/` 底下的截圖、`*.log` 與瀏覽器 profile 資料夾（`.rN-chrome-*`、含 `chrome…profile`）；`--dir` 給狀態資料夾（有 `task-state.json`、沒有 `lines/`）時，從總指揮登記與交接回條找 README 的 `state:`／「待辦正本」指向它的筆記資料夾（與 `takeover --locate` 共用 `noteFolderCandidates`，測試用 `TASK_CLEAN_NOTES_CANDIDATES` 路徑清單取代來源）；剛好一個就掃它並在預覽第二行寫出，零個或多個回 unsupported 並列候選，不說「沒有需要清理」。watcher 的 `cleanupTick` 走同一個解析。
- 工作線判定：資料夾對得上登記線（先比 id、label，都沒有才比 worktree 資料夾名；多條同名時只要有一條沒結案就不掃，全部結案取最晚的 `closedAt`）時，只有已結案且 `closedAt` 滿 14 天才掃（讀 `task-state.json`；`closedAt` 不改）；沒有 `task-state.json` 的任務資料夾：整個資料夾（不算 `.console/`，它每次刷新看板都會被改寫）最新檔滿 30 天沒更動，才把每個工作線資料夾都當未登記線、照下面的規則掃，預覽首行註明；不滿 30 天整個略過並寫「沒有任務狀態檔，最近 N 天內有更動」；對不上任何登記線時，看資料夾內最新檔案的 mtime，滿 14 天視為閒置（理由「未登記工作線，資料夾閒置 N 天」），不滿就略過（「最近 N 天內有檔案更動」）。未登記資料夾裡的瀏覽器 profile 另看自己的最新檔，滿 14 天就是候選（「瀏覽器 profile 閒置 N 天」），即使資料夾其餘部分還在動；其餘檔案仍須整個資料夾閒置。預覽把略過的工作線依原因彙總（每種個數、最多 10 行例子、「還有 N 個」），`--json` 保留全部。永不碰：README*、policy.md、decision-notes*.md、decisions.md、所有 handoff-v*、`history/`、路徑任一段（含工作線資料夾本身）名字含 `keep` 的檔案或資料夾、`task-state` 內任何字串引用到的路徑、檔名或相對路徑出現在任務 README*／board.md 或 `lines/**` 任一 `*.md` 的檔案（比對容忍百分比編碼與 NFC／NFD；任一 md 超過 4 MiB 或讀不到就整個任務的候選全部保護並說明）、已登記但未結案的工作線（只有下一條的舊輪次例外）、符號連結、任務資料夾之外。
- 輪次：未結案的登記線資料夾，或仍在動的未登記資料夾，裡面同一層 `<名稱>-<N>`（N 為整數，如 `shots-3`、`build-12`，瀏覽器 profile 名稱不算）的兄弟資料夾成一組，依 N 數值只留最新 3 個不同的 N，更舊的輪次（理由「被取代的輪次（保留最新 3 輪）」）整個資料夾是候選（`round-dir`）；輪次裡有受保護的檔案時改成逐檔候選（`round-file`），保護的留下。輪次內不只截圖與日誌，任何檔都算，但上面所有永不碰規則照樣套用，另外 `*.md` 一律保護；輪次本身路徑含 `keep` 或在 `history/` 之下整輪保護，仍佔最新 3 輪的名額；引用文件過大或讀不到時整輪保護。已閒置或已結案資料夾本來就整個掃，不另算輪次。
- `--yes` 搬到 `WORKTREE_CONSOLE_TRASH_DIR`（預設 `~/.Trash`）的 `worktree-console-clean-<id>/`，保留相對路徑，先寫 `<config home>/cleanups/<id>.json`（原路徑→垃圾桶路徑）再搬；跨磁碟改複製、核對一致後才移除原檔，絕不 `rm` 未核對的資料。`--restore <id>` 放回原路徑，原路徑已有檔案就不覆蓋並列衝突，可重跑補還原。
- 垃圾桶過期清理：只認 `<config home>/cleanups/<id>.json` 清單記錄的批次（`id`、`trashRoot` 必須等於 `WORKTREE_CONSOLE_TRASH_DIR/worktree-console-clean-<id>`，且還有搬進去未還原的項目），`createdAt` 滿 14 天的批次整個資料夾永久刪除；垃圾桶裡沒有清單的東西絕不動。預覽（`task-clean`、`--own`，`--json` 的 `trashPrune`）列出批次、大小與「尚未刪除」，`--yes` 才刪（刪前重新規劃）。刪除後清單不刪，寫入 `prunedAt` 並標記各項 `pruned`，之後 `--restore <id>` 明說「垃圾桶內容已在 <日期> 永久刪除，N 項無法還原」並回傳失敗，不假裝還原。
- `--own` 同一套預覽／`--yes`／還原，對象是活動紀錄目錄（`RELAY_ROOST_LOG_DIR`／`WORKTREE_CONSOLE_LOG_DIR`，預設 `~/.relay-roost`）`transcripts/` 內 mtime 超過 30 天的檔，以及 `herdr-audit.jsonl` 超過 10 MiB 時搬走 30 天前的前段（沒有時間戳則留最後 10 MiB 整行），其餘用暫存檔加 rename 換上，被搬走的行存成垃圾桶檔。
- watcher（`task-clean-schedule.mjs` 的 `cleanupTick`，不另建 timer／process）每天預覽一次並印一行「清理預覽」；只有 `<config home>/cleanup-state.json` 的 `approved: true`（唯一寫入者是 `task-clean --approve`）才每 7 天實際清一次並印數量、大小與清單編號（同一輪也永久刪除過期批次並另印一行，`lastPrune` 記結果；未同意的每日預覽一行附「另有 N 批…會永久刪除」）。狀態檔在 `cleanup-state.json.lock` 下先認領 `lastCheckAt`／`lastCleanAt` 再規劃與清理（清到一半程序死掉要等 7 天，清單與 `--restore` 照常可用），寫回前重讀以保留 `approved`；`--approve` 等不到鎖時印「清理正在進行，稍後再按一次」。任何失敗只回空，不擋 watcher。測試在 `test/task-clean.test.mjs`，全用暫存目錄與環境覆寫。
