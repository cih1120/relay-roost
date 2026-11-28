<p align="center">
  <img src="./assets/cover/cover@2x.png" alt="relay-roost: One key answers every session." width="100%">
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

> **Language note:** the skills, their prompts and everything the console prints are in Traditional Chinese (zh-TW). This README is in English; a short 繁體中文 summary is [at the end](#繁體中文簡介).

relay-roost is a [Claude Code](https://docs.anthropic.com/en/docs/claude-code) plugin. Open it in a tab of [herdr](https://github.com/herdrdev/herdr) or [Orca](https://github.com/stablyai/orca) and that session becomes the **commander** of a task: it opens worktrees and worker sessions, follows them, puts their questions in front of you one at a time, and shows the whole task as a board of work lines and todos.

It is derived from [worktree-console](https://github.com/chriskang0917/worktree-console) by [Chris Kang](https://github.com/chriskang0917) and keeps its core design: a script-first console, a watcher that reports on its own, and a focus band you answer with one key. relay-roost adds the parts needed when **several tasks, each with its own commander, run on the same machine**.

## Why

worktree-console treats one console as the manager of every session on the machine. In practice, one task usually has one commander and a few workers, and several such tasks run side by side. relay-roost scopes everything to the task:

- a commander sees and touches only its own task's sessions, never another commander's workers;
- the task itself (items, reports, decisions, open questions) lives in a task folder with a canonical `task-state.json`, so progress survives sessions, handoffs and restarts;
- long-running commanders stay warm and hand themselves off before their context runs out, without losing work that is still running in the background.

## Features

- **Commander console.** Give it a ticket or a task and it proposes a repo and branch, creates the worktree and starts a worker session there. Send instructions to any worker, close a worktree once its branch is merged, or archive sessions you want out of sight.
- **Focus mode: one question at a time, answered with one key.** A band above your input box always shows the current question with its options. Press `b` and the console sends what that session expects (`B`, `2`, or the right menu item). Other questions queue behind it; `9` prints the full report into the chat without spending tokens. Focus mode needs a Claude Code build with mods (plugin function hooks), plus the separate `focus-show` plugin.
- **Task board in the side panel.** `0` opens a panel with two tabs. **工作線** (work lines) lists every worker with a live status, unverified reports (★) and pending decisions. **待辦** (todos) draws the task's items as a tree, like a git graph, with a progress summary and a timeline of committed events.
- **Readable at a glance.** Each state has its own glyph and colour: ✳ working, ◊ waiting for your answer, ⊛ waiting for permission, ! blocked, ⍚ awaiting acceptance, ➞ in progress, ◦ todo, ✓ done. Only the states that need you move, and never more than a few at once. `l` shows a legend of the glyphs currently on screen.
- **Task state you can trust.** Items, attempts, reports and acceptance are transactions on `task-state.json`. Reading a report (ack) is not the same as accepting it; completion propagates from small items to their parents. `board.md` and the other Markdown views are generated snapshots.
- **Watcher.** A watcher follows every session in scope. When one stops to ask something, finishes, or needs a permission, the commander tells you which task line it is and what it wants.
- **Automatic handoff (relay).** When a session's context passes a threshold (a share of its window, capped at 250k tokens by default), or its prompt cache is about to expire while you are away, it writes a handoff note and a fresh session takes over in a new tab with the next version of the same name. It waits while the session still has background agents or dispatched jobs running, so nothing in flight is orphaned. A bound commander also keeps a rolling `handoff-rolling.md`, rewritten by a hook on every stop, for when it stops without warning.
- **Commander actions.** Buttons on the panel ask the commander to write `handoff-v<N>.md` for the next session, send it 「狀況」 or 「繼續」, answer the first open question with its own recommendation, or open the next commander. After a 5-hour usage limit, if the commander has not resumed a few minutes after the reset, the panel opens the next one itself.
- **Acceptance from the panel.** Select a group on the 待辦 tab and accept or return the reports waiting for you, one at a time or the whole round in one transaction; a hook stops the model from pressing these for you. `task status` prints a fixed 狀況 view of what waits on you, what runs and what is stuck.
- **Usage pause.** Point it at your status line's usage snapshot and, at 85% of the 5-hour limit, it says so on the panel and refuses to start new workers until you pass `--over-quota`.
- **Ownership safeguards.** Every action that types into a session, opens or closes a pane, archives, or removes a worktree re-checks which task owns the target right before it runs. Sessions claimed by another task are shown but never touched.
- **Themes.** Dracula (default), Gruvbox and Light palettes, shared by the panel, the focus band and the commander buttons.

## Screenshots

<p align="center">
  <img src="./assets/screenshots/workline.png" alt="The 工作線 tab: pending decisions, work lines with progress, sessions and dispatched jobs" width="49%">
  <img src="./assets/screenshots/todo.png" alt="The 待辦 tab: a todo tree with status glyphs, progress bars and a timeline" width="49%">
</p>

<p align="center"><sub>Sample data from a demo task, rendered from the real panel.</sub></p>

## Install

Requirements:

- [herdr](https://github.com/herdrdev/herdr) or [Orca](https://github.com/stablyai/orca). The console runs inside one of their tabs.
- [Node.js](https://nodejs.org/) 22.18 or later.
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

Open Claude Code in a herdr or Orca tab inside one of your repos, then say:

| Say | What happens |
| --- | --- |
| `開中控台` | Starts the console: board, archived sessions, watcher |
| `建立<名稱>任務：<item>、<item>` | Creates a task folder with items and completion criteria, and binds this tab to it |
| `<ticket>`, e.g. `PROJ-123` | Aligns on the ticket, then starts a worktree and worker after you confirm |
| `現在狀況` | Prints the board |
| `看待辦` | Prints the todo tree and timeline |
| `b`, or any reply | Answers the question on the focus band |
| `關掉 <ticket>` | Checks the worktree is safe to remove, then closes it |
| `/relay-roost:handoff` | Hands the current session over to a fresh one |

Task mode is opt-in; nothing changes for plain sessions until you create or bind a task. See [Configuration](./docs/configuration.md) for task locations, themes, the console prompt and handoff options.

## How it relates to worktree-console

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

relay-roost 是一個 Claude Code plugin，衍生自 Chris Kang 的 [worktree-console](https://github.com/chriskang0917/worktree-console)。在 herdr 或 Orca 的分頁裡開啟後，那個 session 就成為一個任務的「總指揮」：開 worktree 與 worker、跟進每個 session、把問題排成一題一題用一個鍵回答，並以「工作線」與「待辦」兩個分頁呈現整個任務。和原專案不同的是，每個總指揮只管自己的任務，同一台機器上可以同時有多個任務各自運作；context 快滿時會自動寫交接說明、由新 session 接力。
