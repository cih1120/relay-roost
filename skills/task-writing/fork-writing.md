# Fork-only text policy

Apply these additional constraints to fork work lines and commander/runner
records; use the shared skill for task creation, reporting and acceptance.
On a width error, rewrite the short field; keep the full fact in evidence.
Use generated panel and handoff snapshots unchanged.

These limits count terminal display cells, not characters or bytes.
CJK/fullwidth characters occupy 2 cells; ordinary ASCII occupies 1.
Use the schema's width calculation; emoji and combining sequences need its rules.
A field is one logical line. Expanded details may wrap.

## Fields

| Field | Max cells | Required content |
|---|---:|---|
| title | 30 | Task/group: concrete scope; leaf: verb + object. |
| line label | 12 | Stable subject; no progress, executor, or generation. |
| nextAction | 26 | One executable verb + object; the next step only. |
| waitingOn | 26 | Named person/role/system + missing action or condition. |
| report summary | 22 | One observed result; preserve any acceptance limit. |
| decision text | 60 | One chosen rule and its essential boundary. |
| question text | 28 | One choice the recipient can answer. |
| option | 24 each | Concrete action or consequence, not “A” or “recommended”. |
| handoff reason | 28 | Why work is being handed off now; not its history. |

Keep full evidence, paths, identities, dates, and authorization scope in their
structured fields or linked records. Shortening must not broaden permission.
A done/cancelled item has no next action; omit nextAction.
An item without an external wait has no waitingOn; omit it.

## Names and identity

- Put the plain name first; show an identifier only as a suffix: 名稱（ID）.
- A title says what the work is; versions, dates and tab codes belong in the report, not the title. Every ticket/MR id you write gets a row in the notes README's 「## 名稱對照」; the panel then shows it as 名稱（ID）.
- A dispatch that does an item's work is called as `TASK_ITEM=<item id> dispatch.sh <role> <brief> --result </absolute/file>`; its start and hand-in are recorded for you, and the hand-in waits in review for 總指揮. Close it with `report accept --by commander` when you verify it; when the owner must verify, submit the real report with `report submit --reviewer owner` (it replaces the dispatch's).
- A new round of the same work starts with `item add --group-title <新一輪> --continues <舊大項>`; the old round's pending reviews fold into it.
- Store names and identifiers separately. Parentheses count when rendered.
- Reuse the line label in board rows, tabs, sessions, and dispatch labels.
- Tab/session: 線名｜角色 vN. Generation belongs to the session, not the line.
- Dispatch: 線名｜動作; run identity stays separate.
- Keep taskId, lineId, itemId, paths, and run identities unchanged on rename.
- Use lines/<stable-line-key>/report-<n>.md and handoff-v<N>.md.
- Increment report number per new report; session generation only per successor.
- Never derive identity, ownership, completion, or authorization from a name.

## Status and handoff messages

Use one changed fact per line; send at most 3 human-facing lines:
名稱｜結果
下一步：動作 OR 等待：誰＋條件
證據：報告入口
Omit unused lines. Keep detailed worker evidence in the report.
State “回報完成，待驗收” when only the worker has claimed completion.
Name unknowns directly: “執行狀態未確認”; never promise a dead run will reply.
Handoff reason supplements the generated snapshot; it does not replace
in-flight run identities, survival mode, result paths, or ownership checks.
Use concrete facts; omit AI self-reference, ceremony, and repeated context.

## Examples: unsuitable field input → focused field

These are historical task excerpts, not live status.
Some inputs are valid evidence prose but unsuitable for a short field.
Rewrites retain one field's meaning; move remaining facts to their own fields.

### title
- “fork 面板 v2 收尾” → “驗收控台面板”
- “模組 5 待辦線圖” → “建立待辦線圖”
- “重複接棒防重” → “阻止重複接手”

### line label
- “worktree-console fork（試用回饋：focus 帶重做、模組 5 待辦、面板 v2）” → “控台改版”
- “工作看板定稿（Codex 外派）” → “舊看板定稿”
- “任務狀態重構 M0→M1（lines/wtc-state-m0/、m1/）” → “任務狀態”

### nextAction
- “試用 worktree-console 後決定丟棄或沿用” → “試用控台”
- “fix5 → 總指揮自跑兩套 → review” → “修正輸出格式”
- “真 session 寫 handoff 文件往返驗證” → “驗證交接文件往返”

### waitingOn
- “模組 1–4 完成，等使用者試用” → “使用者試用控台”
- “Retro…retro 要等我本人在” → “使用者在場複盤”
- “Upstream PR…only after she checks the UI and says 發” → “使用者檢查後授權發 PR”

### report summary
`--outcome` is only `success`, `partial` or `failed`; the observation goes in
`--summary`, e.g. `task run submit --id <run> --executor codex:w1 --outcome partial
--summary 全套測試仍有一項失敗 --evidence <report> --reviewer commander`.
- “Status: done — 模組 1–4 完成，等使用者試用” → “開發完成，待試用”
- “完整 suite：368 tests，367 通過、1 failure、0 errors” → “全套測試仍有一項失敗”
- “實跑：隔離 console task add→start→submit→review→accept，父子 done” → “驗收後父子項皆完成”

### decision text
- “不做一次性清理…只把 flow 改好” → “只清理本次測試產物”
- “先在 fork 魔改，使用者看了喜歡才挑部分發 PR” → “先試用，再選上游提案”
- “原地 handoff＝在本 session 留下 handoff 文件…不 relay、不換 context” → “原地交接只留文件”

### question text
- “commit source CLAUDE.md + settings.json｜A commit／B not yet” → “要提交規則與設定嗎？”
- “zsh junk outside Herdr｜A ignore via ~/.zshrc／B leave” → “要忽略終端殘碼嗎？”
- “工作看板定稿 worktree…試用後決定丟或挑資料沿用” → “舊看板要丟棄或沿用？”

### option
- “A commit” → “提交規則與設定”
- “B not yet” → “暫不提交”
- “A ignore via ~/.zshrc (recommended)” → “設定終端忽略殘碼”

### handoff reason
- “觸發 281k” → “上下文用量 281k”
- “觸發 287k” → “上下文用量 287k”
- “手動（doc mode, work exhausted）” → “無可續做事項，先留文件”

## Related skills
- `worktree-console`: inspect task state and submit supported commands.
- `handoff`: execute the requested handoff mode; this skill only governs text.
