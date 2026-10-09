# Changelog

## Unreleased (fork-local)

- 遠端證據統一以 `scheme://` 判斷，不再因 URI 的父層片段誤擋看板，也不送進本機 SHA-256 讀檔；`report:final.md` 仍是受保護且可驗證的本機證據，歷史 ENOTDIR 路徑處理維持不變。
- 自訂看板路徑保護已登錄證據與保留任務檔案；拒寫時保留原文，連結、大小寫與父層路徑不能繞過。watcher 指引改用同範圍鎖與 `--takeover`，不同任務可各自監看。
- Fork 任務設定改用 `fork-task-mode.json`，預設任務目錄改為設定目錄內的 `fork-tasks/`；舊 fork 設定只複製一次、PR #6 格式略過，共用檔保持不變。測試共用隔離設定目錄，task-home fixture 不再落到真實 home；FORK.md 補上靜態工作符號與安裝／移除殘留。
- 魔改版外觀進 code：待辦改用 ◊ 待回答、➞ 進行、◦ 待辦、✶ 未核對、⍚ 待驗收、✗ 取消（✓、!、= 不變），文字待辦、文字看板與 Focus 共用 `fork-glyphs.mjs`；共用核心 renderTaskGraph 預設不變。工作線待回答 ◊（首要題 ◊／⋄ 交替、新到 ◊／⋄ 閃）、待授權 ⊛（新到 ⊛／· 閃）。80 欄摘要的 ✶ 靠右、前面不留「·」。
- Focus 綁定任務時只留「工作線」（t）與「待辦」（g）兩個牆面分頁，選中分頁兩側 ⋄、未選保留同寬；工作線改用「╭ ⋄ 待決 · N」框與「⋄ 區段 ╌」標題，數字粗、標籤淡。新增待辦分頁（摘要、樹、還有 N 項、已完成 N 項、時間線 · N）；時間線從工作線移到待辦並預設展開。圖例列出新符號與 ⋄ 標記，不留舊符號。
- 修正跨狀態分區的父子階層：項目樹整棵放在最急成員的分區，子項不再與父項分離，更深層的接線累積上層主幹。

- 修正 Herdr 任務範圍：未帶 `--dir` 的 `task`／`task-todos` 只解析本 pane 綁定，未綁定明確拒絕、Markdown 綁定走舊待辦且 typed commands 拒絕，不再退回全域選取；Herdr `task-new` 與所有寫法的 `task-bind`（含 `--`、`--json`）只綁定本 pane、不改全域 task-mode 選取，不支援的選項明確拒絕；正本任務讀取不再寫 live-state。
- 修正完成分區 ★：board 與 Focus 共用模型的區內未核對報告數，正本路徑不再以工作線去重而少算。
- 讀取任務時生成內容未變就不重寫 board.md、pending-hannah.md、decisions.md 與事件鏡像，標頭時間取正本 updatedAt；遺失或損壞仍補寫。
- 「完成後不打擾」六案例改在 Herdr console pane 跑 CLI，Focus 測試讀當次擷取的 before／after／再輪詢資料，逐個動畫 tick 觀察轉換期間不出現新到、完成重播或通知；擷取檔不入庫。

- M3b：board／todos／Focus 從同 revision 的 task-state 共用 view 讀取進度、全部報告與 committed 時間線，不再解析生成文件；歷史報告不佔目前星號，ack 與驗收保持分開。
- Focus 新增靜態 ◇ 待驗收、待辦階層與時間線展開；unknown／interrupted run 與下一步保留首屏，完成預設收合。明確重開按 taskId＋itemId＋attemptId 播一次新到，不重播舊事件。
- Orca／herdr 之外，`board` 與 Focus 讀 task-mode 選取的正本任務（新手路徑不需 commander）；Orca 與 herdr 的既有看板路徑不變。
- Herdr 正本任務綁定與 typed commands／todos 使用本 pane scope，兩任務不借用全域選取；獨立 session 狀態不改寫 item 完成進度。保留尚未遷移的 Markdown-only 路徑供 M4／M5 切換，未部署 runtime cache。
- 修正獨立 runner 重播 `run launch` 的存活判斷：核實獨立 pane、scope、回條與 PID／程序啟動時間，不要求 shell pane 持有原 owner 的 agent session；交付前與原 pane 關閉後重播均保留同一工作、不新增 pane，session-bound 仍核對 agent session。
- 修正 fork `task` 以單次解析的最終目錄選擇執行器，核心／fork 雙向切換、等號與重複參數不再繞過驗證；明確與省略目錄共用 `run start`／`run launch` 宿主操作。
- 重播 run 啟動回條時重新核對宿主、PID 與程序啟動身分，舊回條不撤銷已確認中斷；提交結果同交易撤銷過期通知，投遞前再核對目前狀態。
- fork `task-todos` 終端首屏列出執行異常、run 身分與下一步；補上 CLI／宿主生命週期及完成後不補送通知回歸，移除不再走目錄掃描的失效 N1 測試。
- 修正 M3a 指定待辦目錄時的執行器選擇：入口與執行層共用參數解析，`--dir X`、`--dir=X` 與重複參數最後值一致；跨核心／fork 綁定保留各自驗證、異常區與 durable 補收，補上收集失敗 stderr／退出碼 2 回歸。
- 修正 M3a fork 待辦入口：注入 fork executor，查看待辦保留執行異常並補收 durable 結果；fork read／validate 與鎖內初讀使用 fork validator，核心仍不匯入 fork 模組。待辦生成或收件失敗顯示原因並非零退出，失敗交易不留下時間線事件。
- 新增 M3a 可抽取共用核心：精簡 schema、交易／完成傳播、typed item／直接 report、生成 board、文字待辦與 committed timeline；fork 以具名驗證／生成接點擴充，runs／claims／commander 與精確窄欄限制不進核心 import。
- 新增 task-mode.json 明確啟用、tasksDir 優先序與無 Herdr 的三步首次使用；task-new／state task-bind 不接管 session scope，首次不預建工作線或待答／決策台帳。task-writing 核心教學與 fork-only 欄寬／命名規則分開；既有 Markdown fork 綁定保留，預覽匯入與 Focus 線圖留後續階段。
- 修正 M2 原來源 pane 消失後的恢復入口：已核實接手端可用 handoff 指令按原 claim 補完 closing／notifying，不要求來源仍存活、不另開 successor；普通 Stop 不再重送失敗通知，明確重播失敗會回報並保留通知。
- 修正 M2 交棒在途保護：pane／session 不符不再單獨判死 runner；接手確認與來源保護分開落盤，重播補完未完成保護且不重開 successor。關閉後的核對、異常與通知由脫離來源程序群組的外部程序負責；fake pane close 真正終止來源 hook 與 child，補回事故回歸。
- 新增 task-writing 共用撰寫技能（明確要求的英文例外）及任務摘要顯示字寬硬限制；schema、任務看板／待辦與面板共用 grapheme 字寬。過寬、換行與控制字元明確拒寫，不改 revision；新增 waitingOn／handoff reason，done／cancelled 可省略 nextAction。
- 修正 herdr 交棒改名安全：由新鮮 snapshot 找出來源實際 tab，共用分頁略過改名並記錄；全部交棒範圍核對與接手確認通過後才改名，每次重新核實目標，稍後被其他任務認領也不留下已改名分頁。
- 修正 herdr 交棒新 pane 被其他任務認領時重複輸出 JSON：範圍檢查拒絕即返回，不命名、不啟動、不送接手指令、不關閉舊 pane。
- 修正 herdr 自動／手動交棒遺失 session 名稱：沿用 transcript 自訂標題、備援舊 tab label，尾端版本升一版；新 Claude 與分頁同名，舊分頁關閉前標記已交接，tab 改名失敗只記錄、不阻止交棒。
- 新增 Commander 任務範圍隔離：依 registry 與工作線 receipts 限制 session 顯示、投遞、封存、關閉、清理及自動交棒；未知歸屬明確拒絕操作。
- watcher takeover、續命與交棒狀態按任務分開，操作前重查 session 身分；任務內保留上游續命與交棒策略。
- 新增任務看板資料層：解析工作線與待辦、追蹤最新報告核對雜湊及機械事實新鮮度；提供 task-ack，不改寫 board.md。
- 有任務時 board 顯示六狀態文字看板、待決定事項與未核對回報，包含未連工作線並更新任務 live-state；無任務保留原輸出。
- 新增 task-new／task-bind／task-unbind／task-archive／task-gc：提供任務預設位置、Python 相容登記鍵、安全封存與只搬移不刪除的登記整理，首屏提示建立或重新綁定。
- focus band 與卡片採用共用 Dracula tokens；可見工作中每 150 毫秒花開（包含分區標題）、首要等你每 900 毫秒呼吸，其餘等你固定；帶與任務分頁共用同一身分，不增加資料輪詢，授權與異常保留文字。
- 專注側欄新增已綁定任務的預設「任務」分頁（t）：與文字看板共用資料，呈現待決定、未核對回報與六狀態工作線，支援 36／46／80 格截斷及可見工作卡花開；未綁定維持原行為。
- 總指揮本視窗新增 Pin 保溫、單次 Ping 與原地 handoff 文件操作：送出前重查權限、過期與上游優先，沿用 focus 輪詢並確認確切文件；worker／未綁定拒絕，零 pane 建立或關閉。
- 修正總指揮操作狀態機：所有 watcher 寫入共用投遞鎖，Ping 不覆寫上游保溫；handoff 預存文件防護、不明結果可確認、逾時可用新編號重試，輪詢清除過時失敗。
- 新增 task-todos：從 board.md 待辦與隱藏 metadata 畫靜態順序線圖，支援穩定身分、未核對報告星號、收合／展開、JSON 與中文欄寬截斷，不覆蓋票務 todo。
- 專注帶改為雙層圓角卡片，分列顯示狀態與代號、問題、查看／延後／面板操作及其他待處理；移除階段與 ✨，新項目以「新 N」提示。改善單列截斷、#N 後綴與低高度顯示；≥80 欄隱藏佇列仍保留熱鍵，窄版只保留 0／8／9。
- task-todos 身分納入父項與 NFC 標題，同層重名揭露歧義；移除大小分類，等待／卡住／未核對的後代自動展開，完成項永遠收合，修正深層接線。
- 面板 v2 採用無框精簡卡、只展開選中項目；密集模式提供固定高度的共用詳情與長內容翻頁，記住密度及圖例偏好；完成分區可展開並保留未核對星數。
- 修正工作線與報告關聯，只認明示路徑／line metadata，全部未歸線報告另列；工作線完成與即時 session 分開，授權獨立，總指揮身分以實體任務及存活 session 核實。
- 動畫共用單一時鐘與三個名額；新增一次新到／完成事件、已確認 writing 的 handoff、Pin／Ping／過期等符號，帶與面板相同目標只動畫一處。同 session 換 stop 不冒充新到，完成依實體任務＋工作線身分、新到依 session 身分去重。圖例靜態列出可見狀態族；`l 圖例` 可點擊並以 `l` 切換，宿主熱鍵只接受 0–9／a–z，因此不用 `?`。
- 修正面板 v2 操作導覽：↑↓ 選卡，`v 操作` 進入選中項目的查看、取消封存與上下段操作，↑↓ 在該項目內循環，`v 回清單`／Esc 返回並聚焦原項目；提示 person 關閉先回清單、再按才關閉。漏印提示改為 9 查看問題。
- 修正舊卡點覆蓋即時工作；保留卡點摘要與線完成 ✓。一般無問題列及選中詳情保留最後動態；補回長清單導覽、明確查看、取消封存、捲動、動畫節拍與停鐘、窄版狀態、任務頁切換與總指揮優先序的行為覆蓋。
- 修正 session 清單的圖例與尾頁高度：可見狀態族連同 ★／✓ 共同配置列高，固定清單不再被 flexShrink 裁短；尾頁判定由容量與 footer 共用，重繪維持窗口。最新工作動畫名額不因裁切轉給較舊工作，沒有其他可見動畫時停鐘，揭露最新工作才恢復。可見性依 bodyRows／offset 與程式列高模型計算，不宣稱終端畫格證據；補前三題完整呈現、切帶後查看順序及混合圖例裁切／停鐘回歸。
- 新增 opt-in task-state schema v1、純驗證器與群組進度計算，涵蓋兩層待辦、引用／循環、日期、重開理由及歷史報告；附合成 fixtures、具名測試與格式文件，尚未接入既有入口。
- 新增 opt-in M1 任務交易與 typed task 指令：程序啟動身分鎖、revision 衝突、commandId 內容核對／重播、fsync 原子快照與持久前版備份；完成條件驗證、待驗收／接受／拒絕、父項同交易完成、舊 attempt／規格歷史隔離與本機 durable 結果補收。產生附 revision 的看板／待答／決策離線快照，生成失敗不撤回事實並於讀取重試；尚未接回既有 board／todos／focus／watch／patrol。
- 修正 M1 路徑保護：拒絕反斜線，避免生成看板覆寫結果、設定與工作線報告；回收閘門在 mkdir 即攜帶程序身分，SIGKILL 後可安全恢復且不搶活程序。afterRename 注入移至目錄 fsync 前；備份保留立即前版及最多 20 份舊快照，持鎖清理核實死亡程序的本工具暫存／owner 殘檔。

## 1.0.0

- First standalone release. worktree-console, the handoff skill, the auto-handoff, console-log and focus band hooks, and the focus-show mod moved here from agent-skills.
- The console reads a prompt file when it loads: the near-empty built-in `references/prompt.md`, or your own `~/.config/worktree-console/prompt.md`. Its `## 中控台` section holds extra console rules.
- Kickoff interview: when your prompt has a `## 需求訪談` section, every ticket starts with an interview (goal, acceptance criteria, non-goals) before any coding, then the goal goes to a fresh session. No other plugin is needed. `templates/prompt.md` is a ready-to-copy example; the README lists the format the console relies on.
- herdr: new tabs go to the workspace named after the repo (lowest number when several share the name), or a new one; `console.mjs move` moves a stopped session to another workspace and keeps its conversation and ticket.
- Branch naming rules now ship inside the plugin (`references/branch-naming.md`).
