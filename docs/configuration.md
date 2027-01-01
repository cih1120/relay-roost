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
console.mjs task-new <title>                                  # create a task folder and select it
console.mjs task-upgrade --dir <folder>                       # once per new task: adds questions, runs and decisions
console.mjs task item add …                                   # add an item with completion criteria
console.mjs task question ask …                               # file a question for you as a full card
console.mjs task batch --file <ops.json|->                    # many records in one transaction, all or nothing
console.mjs task report submit --item <id> --evidence <path> --reviewer <role>
console.mjs task report accept --id <report-id> --by <role>   # completes the item and its parents
console.mjs task-todos [--expand] [--json]                    # print the todo tree and timeline
```

`console.mjs` is `<plugin>/skills/worktree-console/scripts/console.mjs`; you normally ask in plain words and the session runs it. `console.mjs task --help` lists every command.

A decision that came from you has to say who carries it out: `decision record` from the owner needs `--item`, `--sequence` or `--no-work "<reason>"`. A question needs its subject, the situation, the consequence of each option and what happens if you do not answer; a missing part is refused with the field to add.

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

## Names for ticket and MR numbers

A notes folder (the folder whose README has a `state: <task folder>` line) may hold `names.md`, a Markdown table of `| code | name |` rows. The panel and `task status` then show 「name（code）」 instead of a bare number. A 「## 名稱對照」 table in the README fills codes `names.md` lacks.

## Report links

`task status` prints evidence as `file://` links. If your notes live in an Obsidian vault, `"reportLinks": "obsidian"` in `config.json` prints `obsidian://open?path=…` links instead.

## Away and back

Type 「離座」 as a whole message in any Claude Code tab before you leave, and 「回座」 when you return (in a commander bound to a task, `away` and `back` work too; elsewhere they are ordinary text); the panel has the same switch, and `console.mjs owner away|back|status` does it from a shell. One switch covers every task.

- While you are away, work goes on: workers, keep-warm and automatic handoffs run as usual. No session opens a menu; questions are filed on the task with a recommendation, and routine worker reports reach the commander in batches (`WATCH_AWAY_DIGEST_MS`, 10 minutes by default; urgent ones at once).
- When you are back, a bound commander answers with the status view only, and asks the filed questions one at a time once you say 「問我」.
- Away is not permission: pushing, deploying, merging and changing settings still wait for you.
- To stop successors as well, add `--no-handoff` (or `console.mjs owner no-handoff on`).

`offline` and `online` still work as the old names. Up to 2.2.0 `offline` also stopped automatic handoffs; now only `--no-handoff` does.

## Questions, pushes and dispatches filed by hooks

Three hooks help a commander bound to a task inside herdr. Each is off until you enable it with `node <plugin>/hooks/<name>.mjs enable` (`disable` and `status` work the same way):

- `ask-panel`: a question the commander asks in a menu is filed on the task too, and a question left in plain prose is sent back to be filed.
- `outward-check`: after a `git push` or a merge, the commander cannot end its turn before tying it to an item, a report or an authorization.
- `dispatch-record`: for an outside dispatch script called as `TASK_ITEM=<item id> dispatch.sh <role> <brief> --result </absolute/file>`, the run is started and handed in automatically. relay-roost does not ship such a script; the result file must be JSON with `status` and the same `taskItem`.

`dispatchRuntime` (see [Handoff options](#handoff-options)) belongs to the same kind of outside tool. So does a relay script of your own: when its output has a `handoff-receipt mode=relay` line, the session that ran it is not handed off a second time. Leave all of these off if you do not have one.

## Your own commander skill

A new commander works from the card that `console.mjs takeover` prints; nothing else is needed. If you keep rules of your own in a skill, name it and the takeover instruction loads it first. Where it differs from the built-in card, your skill wins.

```json
{
  "commanderSkill": "my-commander",
  "commanderTexts": {
    "align": "words the 整理文件 button sends",
    "tidy": "words the 清舊線 button sends"
  }
}
```

Without `commanderTexts` the two buttons send a plain description of the job, which works without any extra skill.

## Checked to-do list

With a file `<task>/.console/item-evidence.json`, the 待辦 tab becomes four sections: what needs you, what can move, what is in progress, and what waits. The file is yours to write, by a script that checks your merge requests or tickets; without it the tab keeps the todo tree.

```json
{
  "at": 1767225600000,
  "items": {
    "<item id>": { "basis": "<see below>", "verdict": "ready", "word": "!42 merged" }
  },
  "conflicts": [{ "iid": 57, "title": "Search page", "target": "main" }],
  "conflictsAt": 1767225600000
}
```

- `at` and `conflictsAt` are epoch milliseconds. A check older than 30 minutes is shown as stale.
- `verdict` is `ready`, `wait`, `review` or `doing`; `word` is the short text at the right of the row.
- `basis` is what the item looked like when you checked it; when the item has changed since, the verdict is ignored. It is four fields of the item in `task-state.json` joined by newlines: `status`, then `title`, `waitingOn` and `nextAction`, each taken from its `…Full` twin when that exists, and empty when missing.
- `conflicts` lists merge requests that conflict with their target branch; they go to the top of 「可以動了」.

To refresh it while the panel is open, set `evidenceTool` in `config.json` (or `RELAY_ROOST_EVIDENCE_TOOL`) to an executable. It is called as `<tool> evidence --task <task folder>` in the background when the last check is more than 10 minutes old (after a failure it is tried again every 3 minutes), and only for tasks that already have the file. There is no default tool; an empty variable turns it off.

## A commander in a Rex tab

The commander of a task may also live in a tab of the Rex terminal app, while its workers stay in herdr. Run `claude` there and ask it to take over the task (`console.mjs takeover --dir <task folder>`).

- It needs herdr running for the workers, and Rex's own Claude Code integration (the session-start hook Rex adds to `~/.claude/settings.json`). Without it Rex cannot name the session, so the console treats the tab as unknown and refuses to type into it.
- The `rex` command is found at Rex's default install location; `REX_BIN` or `REX_BIN_DIR` points elsewhere.
- A Rex commander is not replaced by a fresh session; Claude Code compacts it in place.

## Commanders stay in one conversation

A commander opened by relay-roost compacts at about 300k tokens and is not handed off automatically (`CLAUDE_CODE_AUTO_COMPACT_WINDOW=300000`, `AUTO_HANDOFF_OFF=1` in that session only). `/relay-roost:handoff` still works, and workers still hand off as before. A commander you started by hand keeps your own settings unless it was opened with `takeover --launch`.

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
