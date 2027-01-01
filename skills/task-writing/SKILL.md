---
name: task-writing
description: Create and update worktree-console tasks, completion criteria, reports and acceptance through the task CLI. Use for enabling todo graphs, breaking work into items, reporting results, or writing task summaries.
---

# Task writing

## First use: three steps

1. When asked to enable todo graphs, run `console.mjs task-mode enable --todo-graph`.
2. Create the requested task with `task-new <title>` and run the `task-upgrade` command it prints. Add items with `task item add --title <verb + object> --criterion <observable completion condition> --next <first step>` (a fork task refuses a leaf without `--next`, and an open same-titled sibling with `DUPLICATE_TITLE` unless `--allow-duplicate`); put a leaf under its group with `--parent <group-id>`, or open a new group together with its first leaf with `--group-title <group name>` (the same flags work on `run start --new-item`). Every leaf lives under a group: an add without `--parent` or `--group-title` is refused (`GROUP_REQUIRED`, listing the open groups), and a leaf an answer creates goes under its question's group, else 「未分組」. A fork task refuses an add without `--criterion` (`CRITERION_REQUIRED`) unless `--group` asks for an empty group. Tasks with leaves from before this rule: `task item regroup` previews, `--yes` applies. Write purpose, scope and specification links in README, not progress.
3. Run `task-todos`. Show the actual task folder, leaf progress and committed timeline. No manual JSON editing or session registry is needed.
4. `task-new` creates a reduced state. Without `task-upgrade [--dir <folder>]` there are no questions, runs, batch or `task status` (`UPGRADE_REQUIRED`); `--check` only lists fork-limit violations; titles allow 30 cells.

Commands use `node <plugin>/skills/worktree-console/scripts/console.mjs`.
For a known existing state folder, use `task-bind <folder>`; Markdown-only folders need a separately previewed import, not an overwrite.

## Update and verify

1. Read `task read` and the current evidence. Keep stable IDs independent of names; ordering is not a dependency.
2. Give each leaf a completion criterion, target, evidence type and verifier before work. Give the next action one executable verb and object. Keep summaries single-line and free of terminal controls; put detail in linked evidence.
3. Submit results with `task report submit --item <id> --evidence <path> --reviewer <role>`; evidence must be a report file (for example under `lines/`), not a generated board, pending-questions or decisions view. Attempt/spec identities default to the current item; pass `--attempt` and `--spec-revision` for a delayed result so it stays historical.
4. The assigned reviewer runs `task report accept --id <report-id> --by <role>` or `report reject --reason <unmet condition>`. An exit code, a worker's claim or `report ack` is not acceptance. Successful acceptance completes the leaf and eligible parent in one transaction.
5. Reopen changed scope with `task item reopen --id <id> --reason <reason>`; old results cannot complete the new attempt. Empty/all-cancelled groups are not 100% complete. Model overall acceptance as another leaf when needed.

State changes use typed CLI commands; `task --file` is for structured agent requests.
On a revision conflict, reread and decide again. `task-state.json` is authoritative;
board is a generated offline snapshot with taskId, revision and generation time.
Use README for human context; do not edit board or duplicate progress in README.
Acceptance does not grant commit, deployment or cleanup permission.

## Fork-only: record runs and owner-facing facts (after `task-upgrade`)

Flags only, no JSON envelope; each prints one JSON line. Full table: [task-state-format.md](../worktree-console/references/task-state-format.md).

- `task run start --item <leaf> --label <≤12 cells> --executor codex:w1 --mode independent --next <≤26 cells>`; `task run submit --id <run> --executor codex:w1 --outcome success|partial|failed [--summary <≤22 cells>] --evidence <path> --reviewer <role>`; `task run abort --id <run> --reason <text>` when the worker is lost or superseded (item returns to its prior status).
- 指揮自己做的葉項：`task item start --id <leaf> [--next <≤26 cells>]`（不建 run，核心指令，reduced 也可用）；`--undo` 還原開始前的狀態（只限自己開始、狀態沒變、沒有進行中 run）。`task digest [--dir <folder>] [--section <name>]` 印一屏現況（讀取方式同 `task read`：會取鎖、可能補收並提交待收的 run 結果），被截的群組會在底部附列出其餘的指令。過時項目（空大項、待驗收已過期、寫著在等卻還是排隊、自己開始卻停著、下一步日期已過、排隊 14 天以上）在 digest 只佔一行，`task sweep [--class <類別>]` 逐項列出與可照打的處置指令（只讀）；接手收據的「過時項目」列在每項都於本代動過、或改成 wait／park 前維持未完成。
- `task run start --new-item --title <…> --criterion <…> --next <…> [--parent <group>]` adds the leaf and starts its run in one transaction; a refused start leaves no item.
- 外派的工作：啟動前 `run start`（互動 `agy` 分身用 `--executor agy:<線名> --mode independent`），回來時 `run submit`；交給互動 worker（含 `herdr` `--kind agy` 長時實作／跨 repo 深挖）的交接或首則指令直接附上完整交卷指令（含 `--dir <任務資料夾>`、`--id <runId>` 與相同 `--executor`）與 `console.mjs notify`，由實作者直接回報任務單。看板 worker 數為非總指揮 sessions 加上 running 的 independent runs；已核實在另一個 runner pane 執行、且該 pane 的 session 已計入的 run 不重複計數。
- `task rename --title <≤30 cells>` (also on a reduced task, so an over-long title can be fixed before `task-upgrade`); `task line add --label <≤12 cells> [--worktree <path>]`; `task item update --id <leaf> --line <lineId>` (`--no-line` unbinds).
- `task question ask --subject <the question itself> --text <whole question> --situation <now> --option <≤24> --consequence <what it does> … --recommend <…> --if-unanswered <what you do> --item <leaf>… --source <ref>` (all four card parts or it is refused; see fork-writing.md 「Question cards and 待決 rows」); `task question answer --id <q> --answer <…>`; `task question withdraw --id <q> --reason <…>`.
- `task decision record --text <≤60> --source <ref> (--item <leaf>… | --no-work <why nothing has to be done>) [--supersedes <id>] [--at <past ISO>]`; the decisions view shows only decisions in force. A decision from the owner (its source names them, or is `question:<id>`) names who carries it out or is refused (`DECISION_UNLINKED`): `--item` for each item that does it, opened in the same batch and named `"$N"` when there is none yet; `--no-work` only when nothing follows from it. One answer that asks for two things needs two items. `question answer --decision` takes the question's own items when you give neither.
- Two items become one: `task item cancel --id <old> --into <leaf that takes it over> [--reason <…>]` copies the old completion criteria into the other leaf's criteria (`mergedFrom` says whence). A next step or a reason that only says 併入 is overwritten by the next run or acceptance, and the work is lost; the CLI reminds you when it sees one.
- `task authorization record --text <…> --source <ref> [--at <past ISO>] [--expires <ISO>]`; `task authorization use|revoke --id <a>`.
- Cite the owner instead of retyping them: `--source-ref [<session>:]<last|last-N|~snippet|message uuid>` replaces `--source` on decision/authorization record, question ask, item add and run start. The session defaults to this one (`CLAUDE_CODE_SESSION_ID`); `last` is their newest typed message or menu answer, `last-1` the one before, `~snippet` their newest containing the snippet. The record stores the full text with time and ids; the output line only echoes `"source"` (first 40 characters) for you to check. Tool results, notifications, 中控台 relays and subagent prompts are refused (`SOURCE_NOT_HUMAN`).
- Several writes in one call: `task batch --file <ops.json|-> [--id <batch id>]` with `[{"op":"item add","parent":"g1","title":"…","criterion":"…","next":"…"},{"op":"decision record","text":"…","source":"…"}]`. Keys are the flag names without `--`; `"$N"` is the id entry N (0-based) created (for `item`, the item a `run start` with `new-item` created). All entries commit in one write, each as its own event, or none do: the one output line names the failing entry, its code and message. A resend with the same `--id` replays. Previews, `run launch`, `claim reconcile` and handoffs stay single calls.
- Fork reviewers are `commander` (stored as 總指揮) or `owner` (stored as the configured `ownerName`, which is also accepted); accept and reject also acknowledge the report. `task report ack --settled` acknowledges every accepted, rejected or historical report at once; digest and ★ count only current pending reports.
- Exit code 2 means "committed, a view failed": do not retry the command (a retry adds a duplicate record). `run abort` does not stop an already-launched runner and does not check who aborts. `run submit` needs `--executor` unless the run was started with the default executor.
- Generated views never overwrite a file without the `<!-- GENERATED /` first line; rename them with `pendingPath`, `pendingTitle`, `decisionsPath` in `.console/config.json`.

## Fork-only text policy

When writing a task with work lines, runner/commander ownership or Herdr session
labels, read [fork-writing.md](fork-writing.md) for narrow display-cell limits and
naming rules. Those restrictions do not apply to the shared standalone task core.
