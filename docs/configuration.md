# Configuration

Everything here is optional. Without any settings, relay-roost behaves as a plain console with the Dracula look, and task mode stays off.

## Where state lives

- `${RELAY_ROOST_HOME:-~/.config/relay-roost}/`: console registry, focus state, archive, `config.json`, `fork-task-mode.json` and your own `prompt.md`. `WORKTREE_CONSOLE_HOME` is honoured when `RELAY_ROOST_HOME` is not set.
- `${RELAY_ROOST_LOG_DIR:-~/.relay-roost}/`: the activity log of console and session events (`WORKTREE_CONSOLE_LOG_DIR` likewise). When only `RELAY_ROOST_HOME` is set, the log goes to `$RELAY_ROOST_HOME/log`, so one variable moves all of relay-roost's own state (handy for a sandbox or a second install).
- `~/.config/claude-handoff/`: handoff settings and notes.
- The Linear token, when used, is kept in the macOS keychain under `worktree-console-linear`.

Coming from worktree-console? relay-roost never reads `~/.config/worktree-console` on its own; `console.mjs prompt` prints a hint when only the old directory exists. Keep using it with `export RELAY_ROOST_HOME=~/.config/worktree-console RELAY_ROOST_LOG_DIR=~/.worktree-console`, or link it once:

```sh
ln -s ~/.config/worktree-console ~/.config/relay-roost && ln -s ~/.worktree-console ~/.relay-roost
```

Disabling or uninstalling the plugin leaves configuration, tasks, the commander registry and running watchers in place. Clearing configuration never deletes a task.

## Task mode

Task mode is opt-in. `task-new` and `task-bind` enable it; `task-mode disable` turns it off again (and, inside herdr, unbinds the current pane). The setting lives in `fork-task-mode.json` in the config directory.

Task folders are looked up in this order:

1. `WORKTREE_CONSOLE_TASKS_DIR`
2. `tasksDir` in `fork-task-mode.json`
3. `fork-tasks/` inside the config directory

Inside herdr, binding a task only changes the current pane's registration; other tabs keep their own. Commands that read a task without `--dir` use the pane's binding and refuse when there is none, instead of falling back to some global choice.

A task folder holds `task-state.json` (the source of truth) plus generated views such as `board.md`. The task CLI writes it through transactions:

```sh
console.mjs task item add …                                   # add an item with completion criteria
console.mjs task report submit --item <id> --evidence <path> --reviewer <role>
console.mjs task report accept --id <report-id> --by <role>   # completes the item and its parents
console.mjs task-todos [--expand] [--json]                    # print the todo tree and timeline
```

The `task-writing` skill covers the full workflow. Field-level details are in `skills/worktree-console/references/task-state-format.md`.

## Owner name

`ownerName` in `config.json` is the name the task views use for you: the generated pending view is titled 「待 <ownerName> 回答」, a blocker such as 「等 <ownerName>」 or 「<ownerName> 試用」 counts as 等你, and the handoff prompt says when `<ownerName>` comes back. Blank or missing uses `使用者`.

```json
{
  "ownerName": "Alex"
}
```

New tasks write `pending-owner.md`. A task that already has the legacy `pending-hannah.md` (the name used before `ownerName` existed) and no `pending-owner.md` keeps using that file; both names are recognised as waiting on you.

The panel's accept / return buttons and `task report accept --by owner` record the acceptance under this name. A report is stored with the name in effect when it was submitted, so set `ownerName` before the first report waits on you: after a rename, reports still waiting under the old name drop off the panel and `--by owner` refuses them (accept them with `--by <old name>`).

## Five-hour usage pause

Off unless something tells it where your status line writes its usage snapshot (`{"at": <epoch seconds>, "five_hour": <percent>}`): `RELAY_ROOST_RATE_LIMITS` (or `WORKTREE_CONSOLE_RATE_LIMITS`), or `rateLimitsFile` in `config.json` (`~/` allowed). When a reading under 15 minutes old shows 85% or more, the panel says so and `console.mjs open`／`start` and `task run launch` refuse new workers until you pass `--over-quota`.

```json
{
  "rateLimitsFile": "~/.cache/my-statusline/claude-rate-limits.json"
}
```

## Appearance and themes

Add keys to `config.json` in the config directory; keep any other settings:

```json
{
  "appearance": "roost",
  "theme": "dracula"
}
```

- **appearance:** `roost` (relay-roost's look, the default; the former value `fork` still selects it), or upstream's `refined` and `classic`, drawn exactly as upstream draws them. A missing or unknown value uses `roost`; an unknown value is reported once. With a task bound, the 工作線 and 待辦 tabs always use relay-roost's look.
- **theme:** for the `roost` look, `dracula`, `gruvbox` or `light`; `neutral` and `neutral-light` fall back to `dracula`. The panel, the focus band and the commander buttons share one set of colour tokens (`hooks/board-theme.ts`), so they change together. For `refined`, all five themes apply as upstream documents them; `classic` ignores the theme.
- **motion:** applies to `roost` and `refined` (`classic` has no animation). `true` (default) animates only what needs you: the primary question, one new arrival and a handoff being written. `false` keeps every icon at its first frame and stops the animation timer.

Settings load when the session starts and each time the panel opens, so reopen the panel to apply edits. Only the console's own tab reads the file. A file that is not valid JSON falls back to the defaults with one notice.

## Customizing the console prompt

Every time the console starts it reads one prompt file in full and follows it. To use your own:

1. Copy `skills/worktree-console/references/prompt.md` (near-empty) or `templates/prompt.md` (with a kickoff interview) to `~/.config/relay-roost/prompt.md` (under `$RELAY_ROOST_HOME` if you set it).
2. Edit it. When this file exists the console reads only it, and plugin updates never touch it.
3. Restart the console. `console.mjs prompt` prints which file is in use and whether it has an interview section.

The file has up to two sections, by heading:

- `## 中控台`: extra rules for the console itself, in plain language.
- `## 需求訪談`: if present, every ticket starts with an interview that settles the goal and acceptance criteria before any coding, then a fresh session builds it.

During an interview the new session reads your `## 需求訪談` section, asks you questions until the goal is settled, writes a goal file, and stops. The console relays each question to you, then hands the goal to a fresh session to build it. Whatever you write in the section, keep these, or the console loses track:

- **Question format.** One question at a time, in plain text (no menus), in this shape. The focus band reads the options from it, and an answer like `b` is sent back by letter.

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

`templates/prompt.md` is a complete working example.

## Handoff options

The handoff skill and the auto-handoff hook work without configuration. Optional settings (`cap`, `claudeArgs`, `afterNote`, `noteInstructions`, `effortFromNote`, `waitForBackground`, `dispatchRuntime`) and their environment variables are described in [`skills/handoff/SKILL.md`](../skills/handoff/SKILL.md). With none set, handoff behaves exactly as upstream's.

## Rolling handoff

A commander bound to a task in herdr rewrites `handoff-rolling.md` on every stop, without the model: the task revision, your last message, unfinished background jobs, the last three exchanges and `git status`. It goes to the notes folder whose README points at the task's state folder, else the task folder, so anything pasted into the conversation lands there too. Plain sessions and unbound consoles never write it.

## Context usage notices

Off by default. `node hooks/context-notice.mjs enable` tells a session once each time it crosses 30%, 50% or 70% of its context window; `bands 20,40,60` changes the bands.
