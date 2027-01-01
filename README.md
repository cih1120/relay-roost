<p align="center">
  <img src="./assets/cover/cover@2x.png" alt="relay-roost: Run Claude Code workers with a task board and handoffs." width="100%">
</p>

<h1 align="center">relay-roost</h1>

<p align="center"><b>One commander session for every Claude Code worker: it starts them, watches them, brings every question to you, and relays the work when a context fills up.</b></p>

<p align="center">
  <a href="#install">Install</a> ·
  <a href="#quick-start">Quick start</a> ·
  <a href="./docs/configuration.md">Configuration</a> ·
  <a href="#development">Development</a> ·
  <a href="./CHANGELOG.md">Changelog</a> ·
  <a href="#credits-and-license">Credits</a>
</p>

> **Language note:** The plugin interface, skill prompts, and console output are in Traditional Chinese, with a [short Traditional Chinese summary](#繁體中文簡介) at the end of this README.

relay-roost is a [Claude Code](https://docs.anthropic.com/en/docs/claude-code) plugin for running multiple workers on a task, each in its own git worktree inside [herdr](https://github.com/herdrdev/herdr) or [Orca](https://github.com/stablyai/orca). One commander session stores items, reports, decisions, and questions in a local folder, while a side panel lists what waits on you before active work. When a worker's context fills up, a new session takes over from a handoff note; the commander compacts in place.

It is derived from [worktree-console](https://github.com/chriskang0917/worktree-console) by [Chris Kang](https://github.com/chriskang0917) and keeps its core design: a script-first console, a watcher that reports on its own, and a focus band you answer with one key. relay-roost adds the parts needed when **several tasks, each with its own commander, run on the same machine**.

## Why

worktree-console treats one console as the manager of every session on the machine. In practice, one task usually has one commander and a few workers, and several such tasks run side by side. relay-roost scopes everything to the task:

- a commander sees and touches only its own task's sessions, never another commander's workers;
- the task itself (items, reports, decisions, open questions) lives in a task folder with a canonical `task-state.json`, so progress survives sessions, handoffs and restarts;
- long-running workers hand themselves off before their context runs out, without losing work that is still running in the background, and the commander stays in one conversation.

## Features

- **Commander console.** Give it a ticket or a task and it proposes a repo and branch, creates the worktree and starts a worker session there. Send instructions to any worker, close a worktree once its branch is merged, or archive sessions you want out of sight.
- **Focus mode.** Without a task, a band above your input box shows the current question with its options: press `b` and the console sends what that session expects (`B`, `2`, or the right menu item), and other questions queue behind it. With a task, the band is one line that counts what you have to answer, accept or look at; `0` opens the panel and `9` there prints the full question into the chat without spending tokens. Focus mode needs a Claude Code build with mods (plugin function hooks), plus the separate `focus-show` plugin.
- **Task board in the side panel.** `0` opens a panel with two tabs. **工作線** (work lines) puts what waits for you first, then the work that is out with workers, with how long a stopped one has been idle. Press Enter on a row to print its question in full. **待辦** (todos) draws the task's items as a tree, like a git graph, with a progress summary and a timeline of committed events.
- **Readable at a glance.** Each state has its own glyph and colour: ✳ working, ◊ waiting for your answer, ⊛ waiting for permission, ! blocked, ⍚ awaiting acceptance, ➞ in progress, ◦ todo, ✓ done. Only the states that need you move, and never more than a few at once. `l` shows a legend of the glyphs currently on screen.
- **Task state you can trust.** Items, attempts, reports and acceptance are transactions on `task-state.json`. Reading a report (ack) is not the same as accepting it; completion propagates from small items to their parents. `board.md` and the other Markdown views are generated snapshots.
- **Questions you can answer cold.** A question for you is a card: what it is about, the situation, what each option leads to, and what happens if you do not answer. Incomplete ones are refused, so you never get 「option A or B?」 without the background.
- **Away and back.** Type 「離座」 when you leave: work goes on, nothing opens a menu, and questions are filed. Type 「回座」 and you get one status view, then the questions when you ask for them.
- **Watcher.** A watcher follows every session in scope. When one stops to ask something, finishes, or needs a permission, the commander tells you which task line it is and what it wants.
- **Automatic handoff (relay).** When a session's context passes a threshold (a share of its window, capped at 250k tokens by default), or its prompt cache is about to expire while you are away, it writes a handoff note and a fresh session takes over in a new tab with the next version of the same name. A task's commander stays in one conversation instead and compacts in place. Handoff waits while the session still has background agents or dispatched jobs running, so nothing in flight is orphaned. A bound commander also keeps a rolling `handoff-rolling.md`, rewritten by a hook on every stop, for when it stops without warning.
- **Commander actions.** Buttons on the panel ask the commander to write `handoff-v<N>.md` for the next session, send it 「狀況」 or 「繼續」, answer the first open question with its own recommendation, line up documents with the task (整理文件), or close finished lines (清舊線). After a 5-hour usage limit, if a commander you started by hand has not resumed a few minutes after the reset, the panel opens the next one itself.
- **Acceptance from the panel.** Select a group on the 待辦 tab and accept or return the reports waiting for you, one at a time or the whole round in one transaction; a hook stops the model from pressing these for you. `task status` prints a fixed 狀況 view of what waits on you, what runs and what is stuck.
- **Usage pause.** Point it at your status line's usage snapshot and, at 85% of the 5-hour limit, it says so on the panel and refuses to start new workers until you pass `--over-quota`.
- **Ownership safeguards.** Every action that types into a session, opens or closes a pane, archives, or removes a worktree re-checks which task owns the target right before it runs. Sessions claimed by another task are shown but never touched.
- **Themes.** Dracula (default), Gruvbox and Light palettes, shared by the panel, the focus band and the commander buttons.

## Screenshots

<p align="center">
  <img src="./assets/screenshots/workline.png" alt="The 工作線 tab: what waits for you, then dispatched work in its confirmed order" width="49%">
  <img src="./assets/screenshots/todo.png" alt="The 待辦 tab: a todo tree with status glyphs and progress bars" width="49%">
</p>

<p align="center"><sub>Sample data from a demo task, rendered from the real panel.</sub></p>

## Install

Requirements:

- [herdr](https://github.com/herdrdev/herdr) or [Orca](https://github.com/stablyai/orca). The console runs inside one of their tabs; a commander can also live in a Rex tab.
- macOS or Linux, with [Node.js](https://nodejs.org/) 22.18 or later.
- Claude Code. The focus band and side panel need a build with mods (plugin function hooks).
- Optional: Linear access through Orca (`orca linear …`) for ticket kickoff.

In Claude Code:

```text
/plugin marketplace add cih1120/relay-roost
/plugin install relay-roost@relay-roost
/plugin install focus-show@relay-roost
```

`focus-show` is the `/focus-show` command that prints the band's current report; it is only needed for focus mode.

relay-roost and worktree-console provide the same skills and hooks, so enable one of them at a time.

## Quick start

The first five minutes, in a herdr tab inside one of your repos:

1. Start `claude` and say `建立登入改善任務：整理錯誤訊息、修正重複送出`. The session creates a task with two items, each with a completion criterion, and binds this tab to it.
2. Say `開中控台`. It prints the board and starts the watcher. A band appears above the input box; press `0` to open the panel.
3. Ask for a worker on one item, in your own words. It proposes a branch and, once you agree, opens a worktree and a worker tab.
4. When the worker stops, the commander reports it in the chat. A question filed on the task, a report that waits for your acceptance, and a worker tab with an open menu or permission prompt also appear under 等你處理: press Enter there to read the whole thing, and answer in the chat.
5. Say `現在狀況` at any time for the same fixed status view.

What you can say:

| Say | What happens |
| --- | --- |
| `開中控台` | Starts the console: board, archived sessions, watcher |
| `建立<名稱>任務：<item>、<item>` | Creates a task folder with items and completion criteria, and binds this tab to it |
| `<ticket>`, e.g. `PROJ-123` | Aligns on the ticket, then starts a worktree and worker after you confirm |
| `現在狀況` | Prints the board, or the task's status view when a task is bound |
| `看待辦` | Prints the todo tree and timeline |
| `b`, or any reply | Answers the question on the focus band |
| `離座`／`回座` | You are leaving / you are back; covers every task |
| `關掉 <ticket>` | Checks the worktree is safe to remove, then closes it |
| `/relay-roost:handoff` | Hands the current session over to a fresh one |

Task mode is opt-in; nothing changes for plain sessions until you create or bind a task. See [Configuration](./docs/configuration.md) for task locations, themes, the console prompt and handoff options.

## How it relates to worktree-console

| | worktree-console | relay-roost |
| --- | --- | --- |
| One console manages | every session on the machine | one task; several run side by side |
| Where progress lives | sessions and their conversations | a task folder with items, reports, decisions and questions |
| What the panel lists | sessions | what waits for you, and the work that is out |
| Finished means | the session stopped | a report was accepted against a completion criterion |

relay-roost is an independent, separately installable project, not an official release of worktree-console. It tracks upstream as a git remote and keeps upstream's two looks (`refined`, `classic`) available through the `appearance` setting. Generic improvements are offered back upstream as small pull requests when they fit upstream's design; task scope, commander actions and the task ledger stay here. For questions about the original project, please go to [worktree-console](https://github.com/chriskang0917/worktree-console).

## Development

```sh
git clone https://github.com/cih1120/relay-roost.git
cd relay-roost
npm test
```

Inside a herdr tab, run tests as `env -u HERDR_ENV -u HERDR_PANE_ID -u HERDR_WORKSPACE_ID -u HERDR_TAB_ID npm test`, otherwise tests that open tabs open them in your session. The focus band and `focus-show` tests run with `npm run test:focus` and `claude plugin test mods/focus-show`. Real-terminal regression tests also need `tmux`.

To try a local checkout without replacing your installed copy:

```sh
claude --plugin-dir . --plugin-dir ./mods/focus-show
```

Layout:

- `skills/worktree-console/`: the console skill, its references and scripts
- `skills/handoff/`: the handoff skill
- `skills/task-writing/`: writing tasks, items, reports and acceptance through the task CLI
- `hooks/`: the focus band and panel mod, the auto-handoff hook and the console log hook
- `mods/focus-show/`: the `/focus-show` command, a separate plugin
- `test/`: Node test runner tests and fixtures

See [AGENTS.md](./AGENTS.md) for versioning and contribution rules, and [FORK.md](./FORK.md) for a detailed list of differences from upstream.

## Credits and license

The core design and ideas come from [Chris Kang](https://github.com/chriskang0917)'s [worktree-console](https://github.com/chriskang0917/worktree-console): one Claude Code session as a console for every worktree session, a watcher that reports on its own, one-key answers from a focus band, and scripts instead of tokens for the board, status collection and delivery. Thank you, Chris, for sharing it under the MIT License.

relay-roost is released under the [MIT License](./LICENSE). The original copyright notice is kept as the license requires.

## 繁體中文簡介

relay-roost 是 Claude Code 外掛，用來在單一任務下同時帶多個 worker，各自跑在獨立的 git worktree 裡，分頁開在 herdr 或 Orca。一個總指揮對話會把項目、報告、決定與問題記在本機資料夾，側邊面板先列等你處理的事，再列進行中的工作。worker 的 context 快滿時會寫交接說明，由新對話接手；總指揮則留在原對話就地壓縮。本專案衍生自 Chris Kang 的 [worktree-console](https://github.com/chriskang0917/worktree-console)。
