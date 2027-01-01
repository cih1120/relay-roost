# 與 worktree-console 的差異

relay-roost 衍生自 [chriskang0917/worktree-console](https://github.com/chriskang0917/worktree-console)，以獨立 repo 發布；本檔記錄與上游的差異（文中「fork」即指 relay-roost）。

## 致謝

worktree-console 的核心設計與構想皆出自 [Chris Kang](https://github.com/chriskang0917)：以一個 Claude Code session 作為中控台，在 Orca／herdr 中管理所有 worktree 與 session，由 watcher 主動回報、透過專注模式一鍵回答，以及將看板、狀態蒐集與指令傳送交由腳本處理，以節省 token。這個 fork 建立在他的作品之上，感謝他以 MIT 授權公開分享。

## 為什麼要 fork

我的工作方式是由一個「總指揮」session 負責一個任務，協調數個 worker session；同一台機器上通常有多個任務及各自的總指揮同時運作。這與原專案「一個中控台管理整台機器的所有 session」的設計前提不同，因此以個人 fork 調整任務範圍，而不直接改動原專案。規劃的改動包括：

- **任務範圍的 session 管理**：中控台只管理所屬任務，不介入其他任務的總指揮與 worker。
- **任務導向的工作看板**：依任務資料夾呈現狀態分區、未核對回報與「本視窗」。
- **總指揮專用的保溫、Ping 與 handoff**：作為新功能加入，不改動原專案的 keepalive 與自動 handoff 策略。
- **待辦時間軸**：以類似 git 線圖的方式列出交給總指揮的待辦，區分大待辦與小待辦，並以狀態圖示標示進度。
- **狀態圖示**：工作中固定顯示 ✳；待回答、待授權及事件提示依既有規則動畫。
- **配色與樣式**：調整為符合我終端機環境的配色與視覺風格。
- **題目卡與固定的狀況範本**：要你決定的事寫齊現況、每個選項的後果與不回答會怎樣；「狀況」由指令印出，不由模型改寫。
- **離座／回座**：你不在時工作照跑、不開選單，題目先登記，回來再一題一題問。
- **Rex 分頁裡的總指揮**：總指揮可以住在 Rex，worker 留在 herdr。

這些改動以獨立的小模組為原則，避免改動原專案的預設行為。

## 回饋原專案

上游候選先由維護者檢查實際畫面，明確要求後才直接提出小 PR，不先開 issue。第一支候選為預設關閉的任務清單與文字線圖：共用精簡 schema、交易、完成傳播、直接報告、建立／選取入口、文件模板與 task-writing；不需要 commander、runs／claims 或 Herdr pane。Focus 線圖與 Markdown 預覽匯入另切後續 PR。session scope、總指揮操作、台帳與精確窄欄限制仍留 fork。這個 fork 不代表原專案的立場或發展方向；原專案的問題與建議，請以原專案為準。

## 設定隔離與安裝／移除

- 本地試用沿用 README 的 `--plugin-dir` 方式；任務模式預設關閉，以 `task-new`／`task-bind` 明確啟用。Herdr 選取只登記本 pane。
- Fork 專用 `task-upgrade [--dir <資料夾>] [--check]` 把 `task-new` 建的 reduced 任務一次升為完整 fork 形狀（見 `references/task-state-format.md`）；fork 的標題上限為 30 格。
- Fork 的 task 指令支援 flags：`run start／submit／abort`、`rename`、`question ask`、`decision record`、`authorization record／use／revoke`、`line add`、`item update --line`（需先 `task-upgrade`）；生成視圖不覆寫沒有 GENERATED 標記的既有檔案，檔名與標題可在 `.console/config.json` 設定（見 `references/task-state-format.md`）。
- 設定目錄為 `${RELAY_ROOST_HOME:-~/.config/relay-roost}`。Fork 使用 `fork-task-mode.json`，任務位置依序為 `WORKTREE_CONSOLE_TASKS_DIR`、fork 設定的 `tasksDir`、設定目錄內的 `fork-tasks/`；不讀取 PR #6 的任務選取或預設任務目錄。
- 首次缺少 fork 設定時，只有含 boolean `enabled` 的舊 `task-mode.json` 會原文複製一次；PR #6 的 `{task,tasksDir}` 格式略過。共用檔不修改、不刪除；遷移保留舊 fork 指定的 task／tasksDir，既有任務不搬移。明確設定目錄時，請選 fork 任務，不選 PR #6 的 v2 資料。
- `task-mode disable` 關閉全域 fork 任務模式；在 Herdr 也解除本 pane 綁定，不刪任務。停用／移除 plugin 不會刪除設定、任務、commander registry、報告或已啟動的 watcher。
- 移除前讓各中控台結束自己的 watcher 執行，並用 `task-unbind` 解除各自的 Herdr 綁定；需接手時用同任務的 `watch.mjs --takeover`，只核對同範圍鎖與程序身分，不清理其他任務。移除後保留的設定與 registry 可供重新安裝沿用；任務及證據應先備份，不把清設定當成刪任務。
- 正本看板不可覆寫任何已登錄本機證據（含冒號檔名與歷史報告）；證據父層已變成普通檔案時，不阻擋無關看板補建。看板目標本身仍須通過任務內路徑檢查。

## 外觀設定

- `${RELAY_ROOST_HOME:-~/.config/relay-roost}/config.json` 的 `appearance` 決定 session 分頁與專注帶的外觀：`roost` 是本 fork 的外觀，也是預設（舊值 `fork` 仍可用）；`refined` 與 `classic` 是上游的兩種外觀，照上游原樣繪製。
- 沒有 config.json、沒有 `appearance`、或值不認得時用 `roost`；不認得的值提示一次。只設 `theme`、`motion` 或其他欄位不改變外觀（`theme` 只換 `roost` 的配色）。
- `motion: false` 同時停止 `roost` 與 `refined` 的動畫。`theme` 決定 `roost` 的配色：`dracula`、`gruvbox`、`light` 各有 `hooks/board-theme.ts` 的一組色碼（與 demo 魔改版逐 token 相同），`neutral` 與 `neutral-light` 退回 `dracula`（demo 魔改版沒有中性色）。專注帶與 commander 按鈕和面板共用同一組 token，所以也跟著 `theme` 換色。
- 綁定任務時的「工作線」「待辦」分頁一律是 fork 外觀，不受 `appearance` 影響。
- 外觀值定義在 `hooks/console-theme.ts` 的 `ROOST_APPEARANCE`；改名前的 `fork` 由同檔的別名表對應到 `roost`。

## 本地合併紀錄

- 基底更新至 upstream `4d65a17`（1.2.0）：納入精緻外觀、主題、CI 與分頁焦點保護；移除「狀態」攔截及回覆習慣記憶。既有 memory.md 保留、不讀寫。
- Fork 保留設定隔離、證據路徑保護、task-state 交易與補收、Herdr 本 pane 綁定、scoped watcher／交棒、總指揮操作、雙層專注帶、面板密度／圖例及魔改版符號。工作線與待辦沿用上游延後到繪製完成的焦點機制，並在切頁時揭露選取列。
- `CHANGELOG.md` 跟隨上游版本；fork-only 改動記在本檔，不另發布或修改安裝中的 plugin。
- 合併後的 Focus 補修：魔改版外觀的 session 分頁沿用上游延後到繪製完成的焦點機制；選中卡的操作按鈕緊接在卡名之後，切分頁或上下移動都會讓按鈕順序改變，因此每次移動後重新把焦點釘回選中的卡名（引擎只記按鈕位置，不記是哪顆按鈕）。輪詢拿掉或移動選中列時，工作線、待辦與 session 分頁也用同一個機制把焦點釘回選中列。授權動畫讀取目前可見項目，不保留開面板前的可見清單。
- prune 移除工作樹前沿用任務 ownership 的新鮮檢查，不在 Orca 或 herdr 裡也一樣；來源無法確認時保留工作樹與分支。
- 上游主題與經典外觀在 hooks 內自帶色碼，「hooks 的 hex 色碼只放在 board-theme.ts」的檢查不再成立，已移除。
- 真實終端測試沿用上游缺 tmux 的略過／CI 失敗規則，補上工作線與待辦返回後第一個 ↓、開啟面板後縮至 13 列的可見選取，以及魔改版外觀 session 分頁的選取與焦點。沿用上游的臨時 HOME／CLAUDE_CONFIG_DIR 與預先寫好的設定，另加臨時 WORKTREE_CONSOLE_HOME，不讀寫本機的 Claude Code 設定、安裝中的 plugin 或使用者中控台設定。

---

# Differences from worktree-console

relay-roost is derived from [chriskang0917/worktree-console](https://github.com/chriskang0917/worktree-console) and published as an independent repository. This file records how it differs from upstream ("fork" below means relay-roost).

## Acknowledgments

The core design and ideas of worktree-console are [Chris Kang](https://github.com/chriskang0917)'s work: using one Claude Code session as a console to manage all worktrees and sessions in Orca / herdr, proactive watcher reports, one-key answers in focus mode, and scripts for the board, status collection, and command delivery to save tokens. This fork builds on his work. Thank you, Chris, for sharing it under the MIT License.

## Why a fork

In my workflow, one commander session coordinates several worker sessions for one task, with multiple tasks and their commanders running on the same machine. This differs from upstream's premise of one console managing every session on the machine. A personal fork accommodates that task scope without changing the original project. The planned changes are:

- **Per-task session scope**: the console manages only its own task, leaving other tasks' commanders and workers alone.
- **A task-aware board**: status sections, unverified reports, and a “this window” view organized around my task folders.
- **Commander-only keep-warm, Ping, and handoff**: added as new features without changing upstream's keepalive and automatic handoff strategy.
- **A todo timeline**: todos handed to the commander, drawn like a git graph, split into large and small items, with status icons showing progress.
- **Status icons**: the working glyph ✳ stays static; waiting, authorization and event cues keep their existing animation rules.
- **Colors and styling**: a palette and visual style that match my terminal setup.
- **Question cards and a fixed status view**: a question states the situation, what each option leads to and what happens without an answer; a script prints the status, not the model.
- **Away and back**: work goes on while you are away, no menus open, and questions wait on the task until you return.
- **A commander in a Rex tab**, with its workers in herdr.

These changes are intended as small, separate modules that avoid changing upstream defaults.

## Contributing upstream

The maintainer checks the actual UI first; small upstream PRs are proposed directly only after the maintainer explicitly asks for one, without opening an issue first. The first candidate is an opt-in task list and text graph: reduced shared schema, transactions, completion propagation, direct reports, create/select entry, document template and task-writing skill, with no commander, runs/claims or Herdr pane prerequisite. Focus graphs and previewed Markdown imports are separate later PRs. Session scope, commander actions, ledgers and strict narrow-column limits stay fork-only. This fork does not speak for upstream or represent its direction; please refer to the original project for upstream questions and suggestions.

## Configuration isolation and install / uninstall

Local trials use README's `--plugin-dir` setup. Task mode is opt-in. The fork uses `fork-task-mode.json` in `${RELAY_ROOST_HOME:-~/.config/relay-roost}`; task-directory precedence is `WORKTREE_CONSOLE_TASKS_DIR`, the fork's `tasksDir`, then `fork-tasks/` in that home. When the fork file is missing, a legacy `task-mode.json` is copied once only if `enabled` is boolean. PR #6 selections are ignored; the shared file is never changed or deleted. Migration keeps existing fork paths without moving tasks; explicit selections must not point at PR #6 v2 data.

Disabling or uninstalling the plugin leaves configuration, tasks, commander registry entries and running watchers intact. `task-mode disable` disables global fork selection and also unbinds the current Herdr pane. Before removal, end each console's own watcher invocation and use `task-unbind` for its binding. `watch.mjs --takeover` only takes over the same scope after checking process identity; other tasks remain untouched. Keep task evidence backed up; clearing configuration is not task deletion.

## Appearance setting

`appearance` in `${RELAY_ROOST_HOME:-~/.config/relay-roost}/config.json` chooses the look of the session tabs and the focus band: `roost` is relay-roost's look and the default (the former value `fork` still selects it); `refined` and `classic` are upstream's two looks, drawn as upstream draws them. With no config.json, no `appearance`, or an unknown value the look is `roost`, and an unknown value is reported once. Setting only `theme`, `motion` or anything else does not change the look.

`motion: false` stops the animations of both `roost` and `refined` (`classic` has none). `theme` drives the fork palette: `dracula`, `gruvbox` and `light` each have a token set in `hooks/board-theme.ts` that equals the demo's fork variant, and `neutral` and `neutral-light` fall back to `dracula`. The focus band and the commander chips share those tokens, so they follow `theme` too. With a task bound, the 工作線 and 待辦 tabs are always the fork's, whatever `appearance` says. The value is defined once, as `ROOST_APPEARANCE` in `hooks/console-theme.ts`, where an alias maps the former `fork` to it.
