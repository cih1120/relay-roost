> **Language note:** the skills, their prompts and everything the console prints are in Traditional Chinese (zh-TW). This README is in English; translation is planned.

<h1 align="center">worktree-console</h1>

<p align="center">
  <a href="#install">Install</a> ·
  <a href="#usage">Usage</a> ·
  <a href="#customizing-the-console-prompt">Customizing</a> ·
  <a href="#development">Development</a> ·
  <a href="./CHANGELOG.md">Changelog</a> ·
  <a href="./LICENSE">MIT License</a>
</p>

<p align="center"><b>Run a dozen Claude Code sessions from one: a console that starts them, watches them, and brings every question to you.</b></p>

worktree-console is a Claude Code plugin. You open it in one tab of [Orca](https://github.com/stablyai/orca) or [herdr](https://github.com/herdrdev/herdr), and that session becomes the console for every worktree and Claude Code session across all your repos.

- **Hand it a ticket, get a running session.** Give it a Linear ticket (or just a task). It reads the ticket, finds the parent ticket, proposes a repo and branch name, and after you confirm it creates the worktree and starts a Claude Code session there.
- **Sessions report back by themselves.** A watcher follows every session. When one stops to ask something, finishes, or needs a permission, the console tells you which ticket it is and what it wants.
- **Focus mode: one question at a time, answered with one key.** A band above your input box always shows the current question with its options. Answer `b` and the console sends what that session expects (`B`, `2`, or the right menu item). Other questions wait in a queue (`1`–`5` to jump, `8` to put one off, `0` for a side panel with every session as a card). A full report prints straight into the chat without spending tokens, only when you press `9` (or click the tag, or the card's 「查看問題」). Focus mode needs a Claude Code build with mods (plugin function hooks), plus the separate `focus-show` plugin from this marketplace.
- **One board for everything.** `現在狀況` prints a table per repo: status, ticket, summary, stage (not started, planning, implementing, pushed) and the latest activity, so you can see where every session is.
- **Direct, close and archive from one place.** Send instructions to any session by ticket, close a worktree when its branch is merged, or archive sessions you want out of sight.
- **Automatic handoff.** When a session's context fills past a threshold, or its prompt cache is about to expire while you are away, it writes a handoff note and a fresh session takes over in a new tab. `/worktree-console:handoff` does it on demand.
- **Context usage notices (off by default).** Turn it on and a session that crosses 30%, 50% or 70% of its real context window is told so, once per band, so a background or headless session can wrap up before the window fills. `node hooks/context-notice.mjs enable`, and `bands 20,40,60` to change the bands.
- **A log of how you work.** Every console and session event is recorded under `~/.worktree-console/`, so you can look back at what was started, asked and answered.
- **Make it yours.** On startup the console reads a prompt file you can replace with your own, to add console rules or to have every session interview you before it codes. See [Customizing the console prompt](#customizing-the-console-prompt).

## Install

Requirements:

- [Orca](https://github.com/stablyai/orca) or [herdr](https://github.com/herdrdev/herdr). The console only runs inside one of their tabs.
- [Node.js](https://nodejs.org/) 20 or later.
- [Claude Code](https://docs.anthropic.com/en/docs/claude-code). Focus mode also needs a build with mods.
- Optional: Linear access through Orca (`orca linear …`) for ticket kickoff.

In Claude Code:

```text
/plugin marketplace add chriskang0917/worktree-console
/plugin install worktree-console@worktree-console
/plugin install focus-show@worktree-console
```

`focus-show` is only needed for focus mode.

## Usage

Open Claude Code in an Orca or herdr tab inside one of your repos, then:

| Say | What happens |
| --- | --- |
| `/worktree-console:worktree-console` or `開中控台` | Starts the console: board, archived sessions, watcher |
| `<ticket>`, e.g. `PROJ-123` | Aligns on the ticket, then starts a worktree and session after you confirm |
| `現在狀況` | Prints the board |
| `<ticket> 詳情` | Shows what that session has been doing |
| `b`, or any reply | Answers the question currently on the focus band |
| `關掉 <ticket>` | Checks the worktree is safe to remove, then closes it |
| `清理 branch` or `prune` | Lists local branches and worktrees as CANDIDATE or KEEP (merged or squash-merged, with the reason); deletes only after you confirm |
| `/worktree-console:handoff` | Hands the current session over to a fresh one |

State lives in `~/.config/worktree-console/` (console registry, focus state, archive, settings and your own `prompt.md`), `~/.config/claude-handoff/` (handoff settings and notes) and `~/.worktree-console/` (the activity log). The Linear token, when used, is kept in the macOS keychain under `worktree-console-linear`.

## Customizing the console prompt

Every time the console starts, it reads one prompt file in full and follows it. The built-in one is nearly empty. To use your own:

1. Copy it to `~/.config/worktree-console/prompt.md` (under `$WORKTREE_CONSOLE_HOME` if you set it). Start from [`templates/prompt.md`](./templates/prompt.md) if you want the interview, or from `skills/worktree-console/references/prompt.md` if you don't.
2. Edit it. When this file exists the console reads only it, never the built-in one, and plugin updates never touch it.
3. Restart the console. `node <plugin>/skills/worktree-console/scripts/console.mjs prompt` prints which file is in use, whether it is yours, and whether it has an interview section.

The file has up to two sections, by heading:

- `## 中控台`: extra rules for the console itself, in plain language.
- `## 需求訪談` (the interview): if this section exists, every ticket starts with an interview before any coding; without it, sessions start coding right away. You can still say "interview this one" or "skip the interview" for a single ticket while aligning.

During an interview the new session reads your `## 需求訪談` section, asks you questions until the goal is settled, writes a goal file, and stops. The console relays each question to you, then hands the goal to a fresh session to build it. Whatever you write in the section, keep these, or the console loses track:

- **Question format.** Ask one question at a time, in plain text (no menus), in this shape. The focus band reads the options from it, and an answer like `b` is sent back by letter.

  ```text
  **第 N 題：<question>？**

  <optional background>

  - **a.** <option>: <explanation>
  - **b.** <option>: <explanation>

  建議：<letter>, <reason>
  ```

  Options use lowercase `a`, `b`, `c`. Put nothing after the options except the `建議：` (recommendation) line.
- **Goal file.** Write it to `.goals/<slug>.md` in the main checkout, using the slug the first message gives. The handoff turns its `**驗收準則**` (acceptance criteria) list into the checks the building session must show, skipping items marked 🔧 (no test yet) or ⚠️ (needs a human), and fills in the `**實作方案**` (approach) line.
- **Finish line.** When the goal is settled, reply with only `定稿完成：<absolute path of the goal file>` and wait. The console takes it from there.

`templates/prompt.md` is a complete working example: what to ask about, how to write testable acceptance criteria, and the goal file layout.

## Fork notes

### 三步開始待辦線圖

1. 說「啟用待辦線圖」：agent 執行 `console.mjs task-mode enable --todo-graph`。
2. 說「建立登入改善任務：整理錯誤訊息、修正重複送出」：agent 用 `task-new` 與 `task item add` 建立有完成條件的待辦，回傳實際位置。
3. 說「看待辦」：`task-todos` 顯示文字階層、`0/2` 與已提交事件時間線。

不需要 Herdr pane、commander registry 或手改 JSON。README 只放目的、範圍、spec；`task-state.json` 是正本，`board.md` 是生成離線快照。
`task report submit --item <id> --evidence <path> --reviewer <role>` 可直接回報；`task report accept --id <report-id> --by <role>` 同交易完成小項與父項。讀過（ack）不等於驗收。
Fork 設定放在 `${WORKTREE_CONSOLE_HOME:-~/.config/worktree-console}/fork-task-mode.json`，未設定預設關閉、不改原 session 操作；`task-new`／`task-bind` 明確啟用。缺少 fork 設定時只原文複製一次含 boolean `enabled` 的舊 `task-mode.json`，不修改共用檔，PR #6 格式略過；安裝／移除殘留見 [FORK.md](FORK.md#設定隔離與安裝移除)。
任務位置優先序為 `WORKTREE_CONSOLE_TASKS_DIR`、fork 設定的 `tasksDir`、設定目錄內的 `fork-tasks/`；不沿用 PR #6 的預設任務目錄。
每任務 `.console/config.json` 有 `todoGraph:false`／`boardPath:"board.md"` 預設；啟用線圖時，新任務繼承全域設定。關線圖不停止驗收傳播。
`task-bind <資料夾>` 選取已有 `task-state.json` 的資料夾；Markdown-only 匯入屬後續階段，不會直接覆寫舊文件。
共用核心檔案為 `task-core-{schema,commands,generated,home,cli}.mjs`、`task-store.mjs`、`task-completion.mjs` 和 `display-width.mjs`。
`task-{schema,commands,generated,home}.mjs` 的 commander 綁定、runs／claims、待答／決策台帳與窄欄硬限制留在 fork；既有 session 範圍不由共用任務選取改變。

`board`、`task-todos` 與 Focus 的「工作線」「待辦」分頁讀取同一份已補收結果的正本，顯示 revision、完成進度與 committed 時間線；不從生成 Markdown、報告檔名或修改時間猜測完成。Focus 待辦分頁的「時間線 · N」列出最近 20 筆已提交事件，完成分區預設收合。⍚ 待驗收與 ✶ 未核對分開：核對只清除 ✶，驗收才完成；舊 attempt 的報告保留歷史，不復活已完成項目。unknown／interrupted run 與下一步常駐首屏。
不在 Orca 或 herdr 時，`board` 與 Focus 直接顯示 task-mode 選取的正本任務，不需要 commander 登記；沒有排隊題目時仍可用 `0` 開面板，預設就是「工作線」分頁。「狀態」不再攔截，照常送進對話。
Herdr 下 `task-bind` 與 `task-new` 只替換本 pane 的登記；未帶 `--dir` 的 `task`／`task-todos` 只看本 pane 綁定：未綁定明確拒絕，綁的是舊 Markdown 任務時 `task-todos` 讀舊待辦、typed commands 拒絕，一律不借用全域選取。完成分區標題的 ✶ 是區內未核對報告數，board 與 Focus 同一規則。讀取時生成的 board.md／pending-hannah.md／decisions.md 內容未變就不重寫，標頭時間取正本 updatedAt。session 工作狀態與 item 完成狀態分開，已完成但仍 busy 的 session 保留 ✓，不降低待辦進度。
### 外觀設定

`config.json` 的 `appearance` 決定 session 分頁與專注帶的外觀：`fork`（本 fork 的外觀，預設）、`refined`、`classic`（上游的兩種外觀，照上游原樣繪製）。沒有 config.json、沒有 `appearance`、或值不認得時用 `fork`，不認得的值提示一次；只設 `theme`、`motion` 或其他欄位不改變外觀。`motion: false` 同時停止 `fork` 與 `refined` 的動畫（`classic` 沒有動畫）；`theme` 對 `fork` 只換配色（`dracula`、`gruvbox`、`light`，`neutral` 系列退回 `dracula`），專注帶與 commander 按鈕共用同一組色碼，所以一起換。綁定任務時的「工作線」「待辦」分頁一律是 fork 外觀。下方〈Appearance〉說明上游的兩種外觀。

## Appearance

In this fork the focus panel uses the `fork` appearance by default (see 外觀設定 above); `refined` and `classic` are chosen explicitly with `appearance`. The `refined` appearance has compact status icons and a matching focus band. Each status has its own colour (工作中 green, 待回答 yellow, 待授權 bright magenta, 已回覆 bright cyan, 異常 bright red, 閒置 grey). The stage is a quiet grey tag at the right of the card header from 46 columns up, and the first item of the bottom row below that; 未開工 is not shown. The focus band's name is no longer focusable or clickable; use `9: 顯示問題` to show the question. In both appearances a tab key (pressed again too) puts the selection and keyboard focus on that tab's first card, ↓ then moves one card from there, and `0` opens the panel on 待回覆 with the band's question selected; the other shortcuts and session data are unchanged.

Add these keys to your existing `~/.config/worktree-console/config.json` (or `$WORKTREE_CONSOLE_HOME/config.json`); keep any other settings:

```json
{
  "appearance": "fork",
  "theme": "neutral",
  "motion": true
}
```

- **appearance:** `fork` (this fork's default), `refined` or `classic`. Choose `classic` for the original look of the panel and focus band; it ignores the theme, and uses the same tab and card focus behaviour as `refined`.
- **theme:** `neutral` (default, uses terminal colors), `neutral-light`, `dracula`, `gruvbox`, or `light`. `neutral` leaves foreground text in your terminal's default color.
- **motion:** applies to the `fork` and `refined` appearances. `true` (default) alternates ◆/◇ every 900ms only for the primary question. The current item takes priority, otherwise the first queued question or authorization request does. Every visible authorization ◆ breathes in sync: 1.2 seconds in the blocked color, then 0.6 seconds dim; the label and focus-band rail keep the blocked color. Working sessions and errors stay still. `false` keeps all icons at their initial frame and disables the animation timer.

Settings load when the session starts and each time the panel opens, so reopen the panel to apply edits. Only the console's own tab reads the file. Missing settings use the defaults; an unknown value falls back to its default with one toast per distinct invalid value in the session, and a file that is not valid JSON falls back to all defaults with one toast.

The refined panel calls running sessions **工作中**, questions **待回答**, authorization requests **待授權**, and answered sessions **已回覆**. These are display labels only; the conversation board retains its original status wording. The host controls button typography and hotkey colors; clickable names and keys retain its native styling.

### Themes

Set `theme` in `config.json` to `neutral`, `neutral-light`, `dracula`, `gruvbox`, or `light`, then reopen the panel. `neutral` keeps terminal-native foreground colors and follows Claude Code's panel background. Named themes paint their own panel background: `dracula` — `#282a36`, `gruvbox` — `#282828`, `light` — `#fdf6e3`, `neutral-light` — `#f7f7f5`. Theme changes affect only colors, not session data, layout, or shortcuts. The `classic` appearance ignores the theme and does not paint a background.

The outer panel background covers text, card spacing, and unused rows; inner text rows do not need separate backgrounds. Ink's border cells do not inherit that background. Claude Code's own frame, close row, and tab row remain in its theme colors. The focus band and the rest of the terminal retain their existing backgrounds; pair light palettes with a light Claude Code theme for those surfaces. Both light palettes keep dim text contrast at least 4.5:1 on their panel backgrounds. Every named theme's card borders keep at least 3:1 contrast on its panel background.

Every palette keeps authorization labels in its blocked color while the ◆ glyph breathes between blocked and dim. Invalid theme names fall back to `neutral` with one toast per distinct invalid value in the session.

## Development

```sh
git clone https://github.com/chriskang0917/worktree-console.git
cd worktree-console
npm test
```

Run tests inside a herdr tab as `env -u HERDR_ENV -u HERDR_PANE_ID -u HERDR_WORKSPACE_ID -u HERDR_TAB_ID npm test`. The focus band and `focus-show` tests run with `npm run test:focus` (captures this checkout's CLI task payloads, then `claude plugin test .`) and `claude plugin test mods/focus-show`.

M3b 的 Focus 測試使用實際 CLI 案例擷取的純資料 fixtures（測試沙盒不允許 Node 模組）；修改模型契約時先執行 `node test/fixtures/capture-m3b-focus.mjs` 更新，再執行上述測試。

真實終端畫面回歸測試另需 `tmux` 與支援 mods 的 `claude`。單獨執行：`node --test test/worktree-console-focus-terminal.test.mjs`；使用臨時 `HOME`／`CLAUDE_CONFIG_DIR`（設定預先寫好，不需登入）、臨時 `WORKTREE_CONSOLE_HOME`、假資料及獨立 tmux socket，不讀寫本機的 Claude Code 設定與現有中控台狀態。本機沒有 `tmux` 時這些測試會略過並寫明原因；CI（設了 `CI` 環境變數）上沒有 `tmux` 則直接失敗。CI 由 `.github/workflows/ci.yml` 執行：安裝固定版本的 `@anthropic-ai/claude-code` 與 `tmux`，跑 `npm test`、`claude plugin test .` 與 `claude plugin test mods/focus-show`。

To try a local checkout without replacing your installed copy:

```sh
claude --plugin-dir . --plugin-dir ./mods/focus-show
```

Layout:

- `skills/worktree-console/`: the console skill, its references and scripts
- `skills/handoff/`: the handoff skill
- `hooks/`: the focus band mod, the auto-handoff hook and the console log hook
- `mods/focus-show/`: the `/focus-show` command, a separate plugin
- `test/`: Node test runner tests and fixtures

See [AGENTS.md](./AGENTS.md) for versioning rules.
