# Changelog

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
