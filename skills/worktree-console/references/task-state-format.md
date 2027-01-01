# Task state format (schemaVersion 1)

任務模式維持 **opt-in**。M0 驗證器不做 I/O；M1 交易由明確的 `console.mjs task --dir <任務資料夾>` 入口啟用。M2 僅在已有 `task-state.json` 的任務接入交棒保護與執行異常資料；非任務模式與舊任務資料夾保留原行為。

## M3a 共用核心與首次使用

共用 `task-core-schema/store/completion/commands/generated/home/cli`（store、completion 檔名仍為 `task-store.mjs`／`task-completion.mjs`）只要求 root 身分、items、reports、events。
`blockedBy`／排程／期限可選；單行安全與 cell-width 共用，不套 fork 的精確欄寬。
Fork schema 透過具名的 `validateFields`／`displayLimit`／`extraCollections` 呼叫同一驗證流程；store 接受 `validate`，generated 接受 `boardPrefix`／`extraFiles`，不載入擴充模組。
Fork commands 保留 queue owner、durable run 與 claim 命令，item／report 操作委派同一核心，不複製完成演算法。

三步：`task-mode enable --todo-graph` → `task-new <名稱>` 並由 agent 執行 `task item add`（小項一定掛在大項下）→ `task-todos`。
任務模式的 `task-todos --dir <資料夾>` 與 `--dir=<資料夾>` 都覆蓋目前綁定；重複指定取最後值，依該目錄的正本選核心或 fork 執行器。Fork 保留執行異常並補收 durable 結果；生成或收集失敗將原因輸出 stderr，退出碼為 2。
新任務只有 README、task-state、`.console/config.json` 與生成 board；不預建工作線或待答／決策台帳。
Fork 專用 `task-upgrade [--dir <資料夾>] [--check]`：一次交易把 reduced 狀態補成完整 fork 形狀（questions／decisions／authorizations／lines／runs／claims 補 `[]`），commandId `task-upgrade:<taskId>:<revision>`；已是完整形狀時重跑不再寫入（有升級紀錄時回 `replay:true`）；違反 fork 限制時列出每項並不寫入，`--check` 只列不寫。
Fork 全域 `fork-task-mode.json` 未設定為 enabled:false；task-new／task-bind 明確啟用，選取不改 session 操作範圍。缺少此檔時只複製一次含 boolean enabled 的舊 task-mode.json，保留原檔；PR #6 格式略過。
位置依序採 `WORKTREE_CONSOLE_TASKS_DIR`、fork 設定的 tasksDir、`${RELAY_ROOST_HOME:-~/.config/relay-roost}/fork-tasks`；每任務 todoGraph 預設 false、boardPath 預設 board.md。看板路徑拒絕正本、台帳、保留目錄與已登錄證據，連結及父層路徑不能繞過保護。
`task report submit --item <id> --evidence <path> --reviewer <role> [--attempt <id>] [--spec-revision <N>]` 不要求 run；舊身分只進歷史。
`task report accept --id <report-id> --by <role>` 由指定驗收者完成，同一交易也將報告標為已核對（ack）；fork 的 reject 同樣標 ack，ack 不代替 accept。fork 的 `--reviewer`／`--by` 只認 commander／總指揮（存成「總指揮」）與 owner（存成 config 的 `ownerName`，預設「使用者」；目前的名字也認得），提交時其他角色回 `UNKNOWN_REVIEWER`。其他 typed commands 可用 CLI flags 或保留的 --file envelope。
`task-bind` 只接受已驗證的 state folder；失效綁定拒絕並提示重新綁定，不退回全機。Markdown-only 預覽匯入與 Focus 接線留 M3b／後續 PR。
文字時間線只列正本 committed events；read 持交易鎖補建指定 board，生成失敗不撤回事實。


## File ownership

| Owner | Files and rules |
|---|---|
| Human-authored | `README.md` (purpose, boundaries, spec links), `policy.md` (task exceptions), existing specs and `lines/` reports. Do not duplicate current sessions or progress. |
| Script-owned canonical state | `task-state.json`: versioned items, questions, decisions, authorizations, lines, runs, reports, claims and events. |
| Script-owned evidence | `runs/<runId>/`: brief, launch request/receipt, logs and result manifest. Persist complete results before collecting them into state. |
| Script-owned protection | `.console/`: configuration, transaction lock, revision backups, migration manifest. `live-state.json` holds reconstructible observations, never intent. |
| Generated, read-only | Configured board path, `pending-owner.md` (a task that already has `pending-hannah.md` keeps it), `decisions.md`; `handoff-vN.md` is a snapshot with optional agent-written handoff rationale. |

Generated headers contain `GENERATED / taskId / revision / generatedAt / 離線快照`; `generatedAt` is the state's `updatedAt`, so a read that changes nothing leaves the files untouched while a missing or damaged file is rewritten. Never write generated content back into state. Regeneration failures must be reported and repaired without undoing committed completion.

## Value conventions

All fields below are required unless marked `?`. IDs, text, source references and evidence references are nonblank strings. IDs are unique **within each collection**; typed event references disambiguate collections. `revision`, `specRevision`, `generation` and `order` are nonnegative safe integers. Arrays may be empty unless stated otherwise. Unknown additional fields are tolerated; unknown `schemaVersion` is rejected, never coerced or upgraded.

`Identity = {host, id}` names an executor/owner/actor; validation checks shape, not liveness. `DateTime` is an actual Gregorian date with `T`, hours/minutes/seconds, optional fractional seconds, and `Z` or `±HH:MM` (maximum offset 14:00). `Date` is an actual `YYYY-MM-DD`, interpreted directly in the root timezone, not converted through UTC. Root `timezone` must be accepted by `Intl.DateTimeFormat`. No relative time or offset-free datetime is accepted.

### 顯示文字限制

撰寫規則見 [task-writing](../../task-writing/SKILL.md)。以下欄位使用共用 `display-width.mjs` 的 grapheme 字寬：W／F 與 emoji cluster 為 2 格、結合符號不另加寬、一般字元及面板的模糊寬度狀態符號為 1 格。標點與空格皆計入。

| 欄位 | 最大格數 |
|---|---:|
| root／items.title | 30 |
| lines.label | 12 |
| items.nextAction／items.review.nextAction／items.waitingOn | 26 |
| reports.outcome | 22 |
| questions.text／claims.handoffRequest.reason | 28 |
| decisions.text（只出現在生成文件，不進面板） | 60 |
| questions.options 每項 | 24 |

上限集中在 `task-schema.mjs` 的 `DISPLAY_LIMITS`，ask-panel 與 CLI 共用。fork 交易的 `items.title`、`lines.label`、`runs.label`、`questions.text`、`questions.options`、`items.nextAction`（含 `run start` 的 next）、`items.waitingOn`、`reports.summary` 超寬或含換行時不退件：欄位存單行截短版（結尾「…」計入上限），完整原文存在同列的 `titleFull`／`labelFull`／`textFull`／`optionsFull`／`nextActionFull`／`waitingOnFull`／`summaryFull`；之後欄位被其他指令改寫、截短版不再對得上時，交易自動移除過期的完整原文。待回答視圖（`pending-owner.md`）、digest 與面板卡片顯示完整原文（面板依欄寬截，選中卡片換行讀完下一步）。面板與看板把筆記資料夾 `names.md`（整份是「代號 | 名稱」表；沒有時才用 README「## 名稱對照」補缺的代號）裡的代號顯示成「名稱（代號）」；`item add`／`item update`／`run start` 寫入的文字有 `!123` 或 `ABC-123` 形狀、表裡沒有的代號時，照樣寫入並在 stderr 提醒一次（只提醒，不判斷任何狀態）。root `rename` 與 reduced 狀態仍照下行規則退件。
其他超長回 `{path,code:"display_width_exceeded",message}`；換行、tab、ANSI／控制字元回 `invalid_display_text`，拒絕而不剝除或截短。CLI 訊息如 `items[2].title：34 格，最多 30 格；請縮短名稱，細節移到證據。`，拒絕不改 state 或 revision。
`waitingOn?` 僅為等待摘要，不取代 blockedBy／reviewer／問題關聯；`handoffRequest.reason?` 不取代交接身分。done／cancelled 可省略 nextAction，其餘狀態仍必填；有提供時仍受限制。證據、來源、路徑與授權範圍不受這張摘要上限表限制。


## Schema

| Entity | Fields and invariants |
|---|---|
| Root | `schemaVersion:1, taskId, revision, title, timezone, createdAt:DateTime, updatedAt:DateTime`; updatedAt ≥ createdAt. Required arrays: `items, questions, decisions, authorizations, lines, runs, reports, claims, events`. |
| Item | `id, kind:group\|leaf, parentId?, lineId?:string\|null, title, titleFull?, merged?:{into,from,fromTitle,at}, order, status, nextAction`（done／cancelled 可省略）, `waitingOn?, sourceRef, attemptId, specRevision, blockedBy:string[]`. `titleFull` is the uncut title when the clipped title is replaced by a later write only while still matching; `merged` records the superseding destination and former group when a leaf or emptied group is cancelled as part of a round handoff. Parent, merge and dependency IDs reference items; lineId references lines; `null` means “no line” and stops a child from inheriting its parent’s line (`undefined` inherits the nearest ancestor’s). Root groups and root leaves are allowed; only a root group may parent leaves. No nested groups, third level, hierarchy cycle or dependency cycle. Sibling order values are unique and explicit; array order does not imply a dependency. |
| Item status | `queued / doing / waiting / blocked / parked / review / done / cancelled`. Cancelled requires `cancellationReason`. Optional `reopened:{reason, previousAttemptId}` requires a nonblank reason and a current attemptId different from previousAttemptId. If a cancellation reason remains after reopening, it must still be nonblank. |
| M1 待驗收 | status:review 必須有 `review:{reviewer,requestedAt:DateTime,revisitAt:DateTime,nextAction}`；typed 交易另存 reportId 指向目前交付。取消、重開與完成時移除 review。 |
| Item dates | `scheduledFor?:Date`, `dueAt?:DateTime`, `revisitAt?:DateTime`. Scheduling/reminders are not questions. |
| Leaf completion | `completionPolicy:[{criterion, target, evidenceType, verifier}]`, at least one entry; all four values are nonblank strings. A group has no required completionPolicy. Policy is declarative: the validator does not execute verifiers or infer done from exit status. |
| M1 機械條件 | verifier:sha256 時必須有 evidenceType:file 與 `expectedSha256`（64 位小寫十六進位摘要）；驗證器檢查形狀，完成模組才讀實體證據。verifier:git-merged 時 `target` 為 `<絕對路徑>#<分支>`、`expectedCommit` 為 7–40 位小寫十六進位、可選 `strategy:ancestor\|squash`（預設 ancestor）；完成模組才呼叫 git。 |
| Question | `id, text, options:string[], recommendation?, status:open\|answered\|withdrawn, answer?, sourceRef?, affectedItemIds:string[]`. Affected items must exist; answered requires a nonblank answer. |
| Decision | `id, text, decidedAt:DateTime, sourceRef, supersedes:string[], affectedItemIds:string[], noWork?:string`. Superseded decisions and affected items must exist; cannot supersede itself. `noWork` is why a decision needs no item. |
| Authorization | Same fields as decision, plus explicit `scope` and optional `status:active\|used\|revoked` (absent = active), `expiresAt?`, `closedAt?` (required once used or revoked), `closedReason?`; supersedes references authorizations. An answered question never implies authorization to commit, deploy or mutate a host. |
| Line | `id, label, labelFull?, worktree?, ownerRole?`. The validator does not access worktrees. |
| Run | `id, itemId, attemptId, specRevision, executor:Identity, mode:independent\|session-bound, startedAt:DateTime, endedAt:DateTime\|null, resultRef:string\|null, status:running\|unknown\|interrupted\|completed\|aborted, label?(≤12 格), labelFull?, previousStatus?, previousNextAction?, abortReason?(aborted 必填)`. itemId references a leaf. endedAt ≥ startedAt when present. Old attempts/specs remain valid durable runs. status is one of the five values above (`aborted` keeps `abortReason`). Null end/result permit an in-flight run. |
| Report | `id, itemId, runId?, attemptId, specRevision, outcome, evidence:string[], acceptance, ack:boolean, history?:boolean`. Without history:true, attempt/spec must match the current item. With runId, item/attempt/spec must match that run even for history. Retain all reports, including every unacknowledged report. |
| Report acceptance | `{status:pending\|accepted\|rejected, by?, at?:DateTime, reason?}`. Accepted/rejected require by and at; rejected also requires reason. ack means read, not accepted. This is M0's concrete representation of the §2 acceptance field. |
| Claim | `id, role, owner:Identity, generation, handoffRequest:null\|{id, requestedAt:DateTime, sourceGeneration, reason?}, successor:Identity\|null, phase, adoptedFrom?:Identity`. sourceGeneration must equal the claim generation. phase is nonblank; M0 does not define a handoff lifecycle enum. adoptedFrom marks a claim whose owner adopted the chain instead of being the previous claim's successor, and names that recorded successor; claims written before it existed stay valid. |
| Event | `id, revision, entity:{type,id}, actor:Identity, occurredAt:DateTime, recordedAt:DateTime, commandId`. revision ≤ root revision, recordedAt ≥ occurredAt. entity.type is `task` or a collection name; task entity ID must equal taskId, otherwise the referenced entity must exist. Multiple events may share commandId. |
| M1 交易收據 | 交易事件另存 `requestHash` 與 `result`；兩者隨 state 原子提交。result 保存 typed 指令回傳值，requestHash 核對相同 commandId 的 command／actor／data。 |

`blockedBy` is an array of item IDs: any non-item condition must be modeled as an explicit item. Duplicate references are rejected. The source table does not prescribe nested shapes for policy, identity, acceptance or handoff requests; the shapes above are M0's explicit contract. Run status, outcome, evidenceType, verifier, owner role and claim phase stay open strings rather than speculative enums.

### 舊一輪交接

`task item supersede --from <舊大項>… --into <新大項> [--merge <小項>…] [--move <小項>…] [--yes]` 預設只預覽；`--yes` 在單一交易中把舊大項的未完成小項移到新大項。判斷只看欄位、不讀文字：有執行中 run 的搬過去；`status:"review"` 且 `review.reportId` 指向 `acceptance.status:"pending"` 的報告者併入（移動後取消並記 `merged`，不驗收、報告轉歷史）；其餘搬過去。`--merge`／`--move` 可逐項覆寫。併入的小項把完成條件加進 `--continues` 新建的小項，或新大項底下唯一一個未結且未交件的小項；沒有唯一目標就不搬，結果列在 `criteriaLeft` 並在 stderr 附逐項指令。舊大項沒有未完成小項且傳播後未完成時，也取消並記 `merged`。`item reopen` 會清除 `merged`。`--continues <舊大項>…` 可搭配新建大項的小項或 `run start --new-item`，於同一交易建立後自動套用相同判斷。

## Pure API

`task-schema.mjs` exports `SCHEMA_VERSION`, frozen arrays `ITEM_STATUSES`, `ITEM_KINDS`, `QUESTION_STATUSES`, `RUN_MODES`, and:

- `validateTaskState(state) → {ok, errors:[{path, code, message}]}`. JSONPath locations, stable machine codes and Traditional Chinese messages; no writes, mutation or permission checks.
- `computeProgress(state, groupId) → {done, total, review, cancelled:string[], percent}` for a validated snapshot. Count only that group's direct leaves; cancelled leaves are excluded from total and listed separately. Empty/all-cancelled groups return zero percent, never 100%. A missing/non-group ID throws RangeError. Group status and session activity do not alter leaf progress.

Snapshot validation cannot prove ID stability across renames/reordering, that a removed reopen marker concealed a transition, command idempotency, generation ownership, file existence or verifier truth. Future locked transactions must compare the prior snapshot, enforce transitions and verify evidence; M0 does not claim those guarantees.

## M1 交易與指令

`task-store.mjs` 提供 `readTask(root)`、`commitTask(root, transaction)`、`withTaskLock(root, action)`。正本必須已存在並通過 v1 驗證；建立／綁定與舊格式匯入不在 M1 範圍。

- 寫入順序：exclusive hardlink 鎖 → 讀取與驗證 → commandId 重播檢查 → expectedRevision 比對 → typed operation／完成傳播 → 再驗證 → 持久前版備份 → state（內含 events 與結果）暫存、fsync、rename、目錄 fsync → 事件鏡像與生成文件。
- 鎖保存 PID、固定 UTC／C locale 的 `ps lstart` 啟動身分與隨機 token；owner candidate 完整 fsync 後才以 hardlink 原子取得 `.console/transaction.lock`，不會出現空 owner 窗口。回收在該 inode 專屬仲裁下重驗 dev／ino／token，只回收身分已不符或程序確實不存在的鎖，不依逾時搶鎖。仲裁目錄的名稱在 mkdir 當下即帶回收者 PID、base64url 啟動身分與 UUID；存活或未知身分拒絕搶占，核實死亡後只移除該空目錄並重新競爭。`afterReclaimGate` 注入點在 mkdir 後、舊鎖 unlink 前。
- `.console/previous-<revision>.json` 是完整持久前版；持鎖保留立即前版及最多 20 份更舊快照（`OLDER_BACKUPS = 20`），成功提交後依 revision 清理。正本 rename 是交易提交點，`afterRename` 注入點在 rename 後、目錄 fsync 前；state 與其 events／command result 永遠同一版本。`.console/events.json` 只作可重建鏡像，不作第二正本。
- 原子寫入在目的檔同目錄使用獨立 `.wtc-<pid>-<base64url 啟動身分>-<UUID>.tmp`，名稱長度不隨目的 basename 增加。停用孤兒暫存與 owner 殘檔清理：Node 無可攜的目錄描述符相對刪除 API，根目錄及子目錄均可能被換成 symlink；因此保留殘檔而不冒險刪除任務外文件。交易鎖回收與前版備份保留規則不變；本次寫入自己的暫存檔仍在 finally 清除。
- 同一 commandId 且相同 command／actor／data 摘要才回傳原 result／revision，不重做操作；不同內容回 `COMMAND_ID_CONFLICT`。摘要不含 expectedRevision。之後其他指令已提交，也不覆寫回舊版；revision 衝突需重讀並以新 commandId 重新判斷。
- 生成錯誤回傳 `viewErrors`，不撤回已提交事實；`read`／`validate` 與重播會重試生成。三份文件附 GENERATED、taskId、revision、generatedAt（取正本 updatedAt）、離線快照標頭；內容相同不重寫，遺失或損壞才補寫。
- `.console/config.json` 的 `boardPath` 預設 `board.md`，必須在任務內；所有 taskPath 路徑拒絕反斜線、`..`、絕對路徑與 symlink。看板保護判斷與寫入共用未轉換的 `/` 分隔路徑，拒絕正本／證據／保護檔案路徑。另產生待回答與決策兩份視圖，預設 `pending-owner.md`（標題「待 <ownerName> 回答」，`ownerName` 見 docs/configuration.md，預設「使用者」；已有 `pending-hannah.md` 而沒有 `pending-owner.md` 的任務繼續用舊檔，不另生第二份）與 `decisions.md`（標題「決策」）；`pendingPath`、`pendingTitle`、`decisionsPath`、`decisionsTitle` 可在同一個 config 改，名稱不得與正本、README、policy、看板或彼此相同。看板有「工作線」區段（每條線：名稱、worktree、綁定葉項 done/total、目前葉項的下一步；綁在 group 上的線算該 group 的葉項，見 `task-fork-lines.mjs` 的 `effectiveLineId`），決策視圖有「有效授權」區段（active 者含來源與到期日，另一行計 used／revoked 數）；空集合不印。每份生成檔第一行是 `<!-- GENERATED /` 標記；既有檔案沒有此標記時不覆寫，改回報 view error（檔案不存在才建立）。決策視圖只列未被取代者，被取代的以「另有 N 項已被取代」一行帶過，正本保留。
- `runs/<runId>/result.json` 保存完整原始 submission、run／report、submittedAt 與指令摘要。結果落盤後、state 提交前中斷，`read`／`validate` 在同一鎖內驗來源並補收；沿用原 report ID／requestedAt，舊 attempt／spec 只進 history。壞結果回 `collectionErrors`，不隱藏，也不冒充收件成功。

### CLI

```sh
node skills/worktree-console/scripts/console.mjs task --dir /path/to/task item add --file /path/to/command.json
node skills/worktree-console/scripts/console.mjs task --dir /path/to/task read
node skills/worktree-console/scripts/console.mjs task --dir /path/to/task validate
```

寫入 envelope 為 `{commandId, expectedRevision, actor:{host,id}, data}`；`--file` 是該 envelope 的 JSON 檔案，不是任意 JSON Patch。輸出 JSON；成功 exit 0、生成／補收異常 exit 2、拒絕／寫入錯誤 exit 1。stdout 接 pipe 時先等輸出寫完才結束，超過 64 KiB 的 `read` 不會被截斷。exit 2 可能已有事實提交，須查看 revision／錯誤，不用新 ID 盲目重送。

| 指令 | data |
|---|---|
| `item add` | `kind,title,order,nextAction,sourceRef`；leaf 必須有 completionPolicy；可選 waitingOn、id、attemptId、specRevision（預設 1）、parentId、lineId、blockedBy、日期欄位。初始 queued。fork：同一 parent 已有未完成同名項時回 `DUPLICATE_TITLE`（訊息附既有 id），`allowDuplicate:true`（CLI `--allow-duplicate`）才強制新增；CLI 建 leaf 未帶 `--next` 回 `NEXT_REQUIRED`；CLI 沒帶 `--criterion` 也沒帶 `--group` 回 `CRITERION_REQUIRED`（`--file` 不受影響）。`group:<大項名稱>`（CLI `--group-title`，只配 leaf、不可配 parentId；reduced 狀態回 `UPGRADE_REQUIRED`）在同一交易先建根層大項再把 leaf 掛上去，結果多帶 `groupId`；CLI 建 leaf 沒有 `--parent`／`--group-title` 時 stderr 提醒並列未結案大項（最多 8 個），照樣新增。 |
| `item update` | `id,changes`；CLI `--blocked-by <id>`（可重複）設定相依、`--clear-blocked` 清空，循環或不存在的 id 拒絕；只允許 title、nextAction、waitingOn、sourceRef、lineId（`null` 取消綁定且不再繼承父項的線；需完整 fork 狀態）、scheduledFor、dueAt、revisitAt、blockedBy。`changes.waitingOn:null` 明確刪除等待摘要；省略則保留，儲存 state 仍拒絕 null。完成／取消項先 reopen。 |
| `item move` | `id,order,parentId?`；parentId:null 移至根層；撞同層 order 或非法階層拒絕，不自動重排。 |
| `item start` | `id,next?,undo?`；leaf 的 queued 改 doing 但不建 run（核心指令）；`next` 是新的 nextAction；開始前的狀態與下一步存在 item.selfStarted。`undo:true` 在 selfStarted 仍屬目前 attempt、狀態仍是 doing 且沒有進行中 run 時還原。拒絕 group、非 queued、有進行中 run；之後 `run start` 接手並清掉 selfStarted，`run abort` 回到 doing。 |
| `item reopen` | `id,reason,attemptId?`；新 attempt；可帶更大的 specRevision 與新 completionPolicy，變更條件須增加 specRevision。既有舊報告標 history。完整理由保存於 reopened.reason；nextAction 固定為「依重開理由重新執行」。 |
| `item cancel` | `id,reason`；group 尚有未完成有效子項時拒絕，須明確先取消子項。fork：`id,into,reason?` 把小項併入另一個小項：完成條件（條件、target、verifier 都相同的不重複）加進 `into` 的 completionPolicy，各附 `mergedFrom:{id,title}`，`into` 的 specRevision 不變；取消理由寫「併入「<名稱>」」。`into` 是大項、自己、已結案或 `status:"review"`，或來源已完成 → `MERGE_TARGET`；來源有在跑的 run → `RUN_ACTIVE`。理由寫著併入／併進卻沒有 `into` 只在 stderr 提醒；`report accept`／`item close` 的項目下一步還寫著併入也一樣。 |
| `question answer` | `id,answer,operations?`；operations 為 `{command,data}[]`，只接受上述 item 指令（含 wait／park／resume）與 decision record，原子提交；任何一項失敗整筆不寫，問題仍 open。有 operations 時問題記 `applied:[{command,id}]`。CLI：`--item <id>` 搭配 `--next <下一步>`、`--resume`（可加 `--next`）或 `--wait-on <誰>`；`--decision <文字>` 另記一筆來源 `question:<id>` 的決策（連到 `--item`，沒給就連該題的項目；兩者都沒有要加 `--no-work <理由>`）。回答時另記整組 operations 的 `appliedDigest`（sha256）；已回答且答案與 operations（目標與值）都相同的重送回 `replay:true`、不寫入；答案或任何變更不同回 `QUESTION_CLOSED`。 |
| `decision record` | `text,sourceRef,id?,supersedes?,affectedItemIds?,noWork?,at?`；fork：sourceRef 含 `ownerName`、`owner` 或以 `question:` 開頭時，沒有 affectedItemIds／sequence／noWork 回 `DECISION_UNLINKED`、不寫入；`question:<id>` 的決策沒給時先取該題的 affectedItemIds；noWork 不與 affectedItemIds／sequence 並用；decidedAt 預設由交易產生，`at` 可補記過去時間（含時區的有效 ISO，不可未來）；不產生授權。 |
| `run start` | `itemId|newItem,executor:{host,id},mode,id?,owner?,hostIds?,launch?,label?,next?`；`newItem` 是 item add 的資料（CLI `--new-item`），同一交易新增 leaf 再啟動，被拒時不留下項目；`next` 是 leaf 變 doing 後的 nextAction（預設「等待 run 交付結果」）；先落 `runs/<id>/request.json`。無 launch 時只記錄意圖；有 launch 時 CLI 接著啟動宿主。 |
| `run submit` | `id,outcome,summary?,evidence:string[],reportId?,review?`；outcome 只收 `success|partial|failed`（其他值 `INVALID_OUTCOME`、不改狀態），觀察寫在 summary（≤22 格，`report submit` 同）；只有原 executor 可提交；先落完整結果 manifest，再提交 report 與完成狀態；同 run 只提交一次，owner 換代不阻擋結果。 |
| `run abort` | `id,reason`；僅 running／unknown／interrupted 的 run；run 變 aborted，項目若仍 doing 在該 attempt 就回到 run 前的狀態與下一步。 |
| `rename` | `title`（≤30 格）；reduced 狀態也可用。 |
| `question ask` | `text,options?,recommendation?,sourceRef?,affectedItemIds?,id?`；status 為 open。`id` 已是 open 題時改寫同一題（回 `reasked:true`，未帶的 options／affectedItemIds 保留），已回答或撤回回 `QUESTION_CLOSED`，不會多出第二題。 |
| `authorization record`／`use`／`revoke` | record：`text,sourceRef,scope?(預設 task),expiresAt?,at?,id?`；use／revoke：`id`（revoke 可帶 `reason`）；已 used／revoked 回 `AUTH_CLOSED`，use 已過期回 `AUTH_EXPIRED`。 |
| `line add` | `label,worktree?,ownerRole?,id?`。 |
| `line close`／`line reopen` | `id`。CLI 不帶 `--yes` 只預覽（`preview:true`、`blockers`），不寫入；`--yes` 才關。線上還有未完成葉項、未驗收報告或未收回 run 時回 `LINE_OPEN` 並列出每項，不代為驗收或取消。關閉的線記 `status:"closed"`、`closedAt`，看板／digest／面板不列，只計「另有 N 條已關閉」；`line reopen` 移除兩欄。 |
| `item wait`／`item park`／`item resume` | wait：`id,on,until?,next?`，狀態 waiting、`waitingOn`＝on、下一步預設「等 <on>」；park：`id,reason,until?,next?`，狀態 parked、完整理由存 `parkedReason`、下一步預設「停泊：<理由>」。`until` 須為未來時間，寫進 revisitAt。第一次暫停時把原狀態與下一步存進 `paused`（同 attempt 再暫停不覆寫）；resume：`id,next?` 還原原狀態與下一步並清掉等待欄位，`--until` 設的 revisitAt 一併移除。只限小項；完成／取消回 `ITEM_FINISHED`、待驗收回 `ITEM_REVIEW`、不是等待或停泊回 `NOT_PAUSED`。相依完成不會自動 resume。 |
| `report accept` | `id,by`；指定驗收者接受目前 review 報告，完成 leaf 並傳播父項。 |
| `report reject` | `id,by,reason`；指定驗收者拒絕目前交付，項目 blocked。完整理由保存於 acceptance.reason；nextAction 固定為「依拒絕理由修正交付」。 |
| `report ack` | `id`；只標已讀，包含歷史報告，不變更完成狀態。fork 的 `--settled`（不帶 id）一次標完所有已驗收、已拒絕或歷史報告；加 `--preview` 只列 `wouldAck`、不寫入。年齡本身不算可標。 |
| `outward list` | 不需 envelope；列出 `.console/outward/` 尚未結案的外部動作（`actions:[{id,command,at,session,settled}]`）。 |
| `outward settle` | `--id <12 位 id>` 加 `--item <id>`／`--report <id>`／`--authorization <id>`／`--none <理由>` 其中一個；先純讀確認引用的 id 存在，再只把 `settled:{at,ref,reason?}` 寫回該動作自己的檔案，不改 task-state.json。 |
| `snapshot` | 純讀取正本，不取鎖、不補收、不生成檔案；預設印 taskId、revision、generatedAt 與摘要。`--header` 只印首行，`--json` 回傳 taskId、revision、updatedAt、state。 |
| `reconcile --notes <資料夾>` | 唯讀對帳待補收結果、遺失證據、未登記回報、筆記已收但面板待驗收及 README 總指揮登記；`--json` 列出 findings，差異不影響成功結束碼，不代為驗收、核對或授權。 |
| `notes-sync --notes <資料夾>` | 只原子更新筆記資料夾的 panel-status.md，包含同 revision 摘要、待回答全文與對帳差異；內容相同不重寫，拒絕覆寫沒有 GENERATED 首行的手寫檔案。筆記資料夾須在任務正本資料夾外。 |

Fork 每次提交後，項目已完成或取消、或同項目已有較新目前報告時，仍待驗收的舊報告轉為歷史。fork 狀態（有 runs）的 digest reports 段與 ★ 只算目前 attempt 仍待驗收的報告，其餘未核對的併成一行 `+N history`；reduced 狀態的 ★ 維持核心規則。runner 結果補收（durable 或 `submission.json`）接受舊的 `failure`（記成 failed）與自由格式驗收者。
| `digest` | 與 `task read` 一樣先對帳（取鎖、可能提交待收的 run 結果），旗標 `--dir`、`--section <alerts\|lines\|doing\|review\|blocked\|waiting\|queued\|parked\|runs\|reports\|questions\|authorizations>`（`due` 是 alerts 的舊名）；第一行 `open leaves: N`（非 done／cancelled 的 leaf 數），超過行數預算的群組印剩餘數與 `--section` 指令。reduced 狀態沒有資料的區段不印。第一段 `alerts` 逐列標分類：`[要處理]` 中斷或未確認的 run、`[要核對]` 未確認的交棒 claim、`[可恢復]` 相依都完成的等待／受阻／停泊項、`[到期]`／`[到期·合法等待]` 過了 dueAt／revisitAt（提醒核對，不是關閉理由）、`[離座]` 擁有者離座或不交接。 |
| `read`／`validate` | 不需 envelope；在鎖內補收本機 durable run 結果、讀取／驗證並重試事件鏡像與生成；read 回同 revision 的 state。 |

`run abort` 不會停止已啟動的 runner，也不檢查是誰在中止。CLI exit code 2 表示「已提交、但某個視圖寫失敗」，不要重送該指令（重送會多出一筆重複紀錄）；用 `read` 重試生成。`run submit` flags 只有在 run 的 executor 是 CLI 預設（local:task-cli）時才可省略 `--executor`。

Run 狀態：`running`、`unknown`、`interrupted` 仍可交付或中止（非終態，`activeRun`）；`completed`、`aborted` 是終態。上列新指令都需要完整 fork 狀態；reduced 狀態回 `UPGRADE_REQUIRED` 並要求先 `task-upgrade`。

### 完成規則

`outcome:"success"` 不等於完成。M1 支援的機械 verifier 為 `sha256` 與 `git-merged`：sha256 policy 須有 `evidenceType:"file"`、任務內 target 與 `expectedSha256`（64 位小寫十六進位）；report.evidence 須列 target，程式讀取實體檔案比對摘要。git-merged policy 的 `target` 是 `<絕對路徑>#<分支>`、`expectedCommit` 是 7–40 位小寫十六進位、可選 `strategy`（預設 `ancestor`）：ancestor 以 `git merge-base --is-ancestor` 判定；squash 須在 report.evidence 列 `git:<squash commit>`，該 commit 是分支祖先，且 `git diff <expectedCommit 與 squash^ 的 merge-base> <expectedCommit>` 與 `git show <squash>` 的 `git patch-id --stable` 相同。git 失敗（repo 不存在、分支不存在、commit 不可解析）一律算未滿足，不會拋出交易外。全部機械條件符合才自動 accepted／done；不符合 blocked，完整條件保存於 report.unmetCriteria，nextAction 固定為「補足報告中的完成條件」，不截短條件。

其他 verifier 視為人類／語意驗收。提交須帶 `review:{reviewer,revisitAt,nextAction}`，revisitAt 為未來含時區時間；requestedAt 由交易產生。item.review 保存以上欄位及 reportId，item.nextAction／revisitAt 同步；accept／reject 只接受該指定驗收者。accept 前重驗混合條件的機械證據，檔案被改動不得完成。ack 或 runner 自述不代替驗收。

所有有效子 leaf done，非取消 parent group 同交易 done；空 group／全取消 group 不自動完成。reopen／move／新增使完成父項重新 queued。舊 attempt／spec 提交只進 history，不改目前項目；回答問題立即退出 pending，但不完成答案要求的施工。

## M2 在途工作與單一交棒

- `launch:{argv,cwd,report:{evidence?,review?}}` 使用絕對 cwd 與無 NUL 的 argv；語意驗收須提供 review。`run launch` 的 envelope.data 為 `{id}`，只啟動尚未保留 launch 的原請求；結果不明時只核對原身分，不另啟動。
- run 保存 `owner`、`executor`、attempt／spec 與 `hostIds`；獨立 runner 在自己的 herdr pane 執行，不是總指揮的背景 child。runner 先落啟動回條、output.log、submission.json，再走 M1 `run submit`；原 owner 換代或來源 pane 關閉後仍可提交。`read`／`validate` 可補收落盤的 submission。
- claim 依 taskId／role／sourceGeneration 唯一；relay、Stop hook 與手動接手共用保留。`handoff prepare` 的 data 為 `{role?,sourceGeneration,requestId,reason?,hostIds?}`；`handoff accept` 為 `{id}`，actor 必須是已核實 successor。結果不明只核對原請求；確認後不再啟動 successor，舊 owner 的隊列寫入回 `OWNER_RETIRED`。
- 接管斷掉的交棒鏈：本任務現任總指揮若不是上一個 confirmed claim 的 successor（例如經文件交接、手動開新 session 或重開機續接而接手），可由 `beginTaskHandoff` 保留 generation previous+1 並記 `adoptedFrom`（被接管的 successor）；任務有接手紀錄時須先跑 takeover 成為最新一代。Herdr 的下一代總指揮交棒，包括原 successor 的 relay，都在保留交易鎖內重新讀取同一 server 的 snapshot 與 commander registry：pane 必須綁定本任務，登記的 `session_id` 不得缺失，且須與 caller 及 live session 一致。證明不成立回 `OWNER_MISMATCH`；上一個 claim 尚未 confirmed，或接管者曾在鏈上出現過時，回 `OWNER_MISMATCH`／`GENERATION_CONFLICT`。既有 claim 的重播／恢復不要求新的現任證明；首代保留與非 Herdr 的 relay 維持原行為。接管只由 `beginTaskHandoff` 呼叫，`handoff prepare` 指令無法自稱接管；同一 role 同時只有一個未 confirmed 的 claim。
- 交棒鏈依來源角色分開：Stop hook 與訪談轉執行（`console.mjs handoff`）由 `beginSourceHandoff` 先判定來源，再保留 claim。來源的 session、pane 與 herdr 範圍對上本任務某工作線最新的啟動回條（只寫文件的接力回條沒有 worktree，也照 doc 所在的 `lines/<線名>/` 認線，但同一條線依寫入時間最新的回條要是它），或它是該線 `worker:<線名>` 鏈最新一代已 confirmed 的 successor（successor pane 與 herdr 範圍也要相符），就走 `worker:<線名>` 鏈；否則 registry 有這個 pane＋session＋herdr 範圍綁定本任務的精確登記（同 pane 舊 session 的登記不算），而且任務有接手紀錄（`.console/takeovers.json`）時它是最新一代的 session＋pane＋herdr 範圍、或在最新一代之後請求的總指揮鏈最新 claim 的 successor（沒記 successor 時看目的 pane；剛被交棒、還沒跑 takeover），才走 `commander` 鏈；只綁定的 worker、被更新接手紀錄取代的前任都不算，接手紀錄讀不懂也不算。都不成立時 `beginSourceHandoff` 回 `CLAIM_ROLE`，不認領、不開分頁。Stop hook 的自動交棒只對沒有綁定本任務的來源（`unclaimedSource`，registry 讀得到）不呼叫它、不認領任何 claim，在舊分頁的資料夾照一般 session 自己交棒（事件記 `unclaimed`）；綁定的照樣被拒，不降級。交棒前先以 `confirmOwnArrival` 用自己的 transcript 確認以自己為目的地的未決 claim，送達檢查漏掉的接手者才認得出自己的線或代數。watcher 的快取交棒或中控台把範圍委任給來源，只授權操作，不代表來源是總指揮，也不從交棒說明文字判線。工作線 claim 的 `hostIds.actor` 保存委任的總指揮範圍，`task-source-worker.mjs` 以它核對並關閉未綁定的 worker 來源；缺少就保留來源。worker 接手者不綁定任務、不接中控台、不帶總指揮 model 參數，即使來源 worker 曾被手動綁定或登記成中控台。工作線經啟動器換人後，新回條的 worker 可接管該線（記 `adoptedFrom`），被接管者不再代表該線。
- 同一 generation 已有別人的未 confirmed claim 時仍回 `OWNER_MISMATCH`，訊息列出 claim ID、鏈與代數、phase、原來源 session／pane、目的 pane（與已知 successor）、請求時間與下一步；不自動作廢、不跳代，作廢須經明確授權的 reconcile。
- `task claim reconcile --id <claim> (--confirm --evidence <接手 transcript> | --void --authorization <授權 id> --reason <理由>)`（fork，持 task lock）只處理該 role 最新一代、尚未 confirmed／void 的 claim，不刪 claim、不改 owner、不跳代，也不查目的 pane 是否還在。`--confirm`：transcript 須有一則非 meta 使用者訊息（貼上內容先拆包裝）以「接手交棒：」開頭、提到 claim owner 的 session ID 或與 `promptHash` 吻合（exact／prefix；afterNote 改了說明路徑時指令不含 session ID）、時間不早於 `handoffRequest.requestedAt`，且 sessionId 不是 owner；它就是 successor（claim 已記不同 successor 回 `SUCCESSOR_CONFLICT`）。`promptHash` 只比對不擋，結果記在 `reconciled.match.hash`：`exact`、`prefix`（訊息在空行後多出同時打的字，前段吻合）、`mismatch` 或 `unrecorded`；有 `goalHash` 時同一 session 之後須有同一段 `/goal`。通過後 phase 改 confirmed、記 successor、confirmedAt 與 `reconciled:{action,at,by,evidence,promptAt,match}`，下一代照接管規則（adoptedFrom）。`--void`：授權須 active、未過期且 `scope` 等於 claim ID（否則 `AUTH_SCOPE`），使用後標 used；claim 改 phase void 並記 `voidedAt`、`voidedBy`、`reason`、`authorizationId`。工作線鏈（`worker:<線名>`）最新一代未決 claim 在該線已關，或沒有記下 successor 且請求滿 6 小時（`WORKER_CLAIM_LAPSE_MS`）時算失效（`lapsedWorkerClaim`）：`task read`／`digest` 等讀取路徑像補收 run 一樣自動以 `local:task-reconcile` 作廢，`--void` 不帶授權也可，claim 記 `lapsed`（原因）不記 `authorizationId`；已記 successor 的與總指揮鏈不會失效。void 是終態：重播、記錄或接受該 claim 回 `CLAIM_VOID`。上一代 void 時只有通過現任證明（`provenCommander` 或該線證明）的來源能保留 generation+1，新 claim 記 `supersedes`；除了被作廢那代的 owner，鏈上出現過的 session（含被作廢那代記下的 successor）回 `GENERATION_CONFLICT`；`handoff prepare` 自報 generation 同樣拒絕。`--confirm` 的 transcript session 若已在鏈上也拒絕。送達檢查漏掉的接手（`confirmLateClaim`）：交棒被未決 claim 擋下時（任何來源）與 takeover 的「未確認交棒」列，先找 claim 記的 successor、snapshot 裡目的 pane 的 session、目的 pane 在請求後的接手紀錄，以各自的 transcript 照 `--confirm` 規則自動確認，過了才走作廢或擋下。證據不足回 `CLAIM_EVIDENCE`，已結束或非最新一代回 `CLAIM_SETTLED`。
- 歸屬比對時，筆記資料夾的 README 若有 `state: <路徑>` 或「待辦正本：魔改版任務 <路徑>」行，且該路徑有 `task-state.json`，這個筆記資料夾與該狀態資料夾視為同一任務：綁狀態資料夾的總指揮可操作 receipt 指向筆記資料夾 `lines/` 的 worker，反之亦然。只影響歸屬判斷，各 pane 綁定的資料夾、看板與範圍狀態路徑不變。
- `confirmed` 僅代表接手已確認；`sourceProtection.phase` 另記 `retained`（保留來源）、`closing`（關閉及後續核對未完成）、`notifying`（異常通知待補送）或 `completed`。重播恢復未完成的來源保護；Stop hook 的 done 記錄仍恢復未完成核對，但普通 Stop 不補送 notifying。已 completed 不再關閉；retained 可由明確重播重新核對。
- 關閉來源 pane 前重查 session-bound runs；存活或無法核實都保留 pane 與原因。宿主缺 pane／session 不符不能證明 runner 死亡，仍核對 PID／process-start；存活但 session 無法核實標 unknown。死亡標 `interrupted`，無法核實標 `unknown`，保存下一步；生成看板與 task-view 的 `runAlerts` 都揭露異常，無新增視覺設計。
- 任務交棒的來源保護由脫離來源程序群組的 `task-source-worker.mjs` 持有；以 claim 內 PID／啟動時間避免並行關閉。關閉後由它再次核對、保存來源保護結果及交棒事件，異常直接通知確切 successor（送出前重查 session／任務範圍），不依賴已被終止的來源 hook。fake host 關 pane 會 SIGKILL 來源程序群組；測試包含啟動回條在關閉前後交錯的事故。
- run 異常同交易保存 `pendingNotice`，通知寫進任務收件匣（`storeNotice`，id 由 claim 與通知內容雜湊而來，同一則重寫不重複；由總指揮的 watcher 在它閒置時轉交，不打字進任何分頁）成功後才核銷；提交後、寫入前中斷仍可由 confirmed 重播補送。寫入後、核銷前中斷重播時寫同一個 id，不重複。寫不進收件匣才算通知失敗，保留 notifying，不自動重送或另開 successor。關閉前除 session 身分外，也重新核對來源仍綁定原任務，改綁或解除綁定時拒絕關閉。
- 明確恢復入口：在原任務已綁定、身分核實的來源或接手 pane 執行 `console.mjs handoff --path <worktree> --from <原來源 pane> --file <原 goal 檔>`。confirmed 原 claim 直接恢復來源保護，不另開 successor；來源已關閉時不要求來源 session 存在，以存活接手 pane 的宿主 session 與 scope 授權。通知仍失敗時指令回失敗並保留 notifying／pendingNotice，普通 Stop 不重送，下一次明確重播才補送。
- `run.nextAction`、`claim.nextAction`、`launch.report.review.nextAction` 限 26 格；`launchLabel` 限 12 格。完成報告沿用 M1 驗收規則，不以 runner exit 0 冒充完成。
- 測試清理必須等 runner 真正退出：state 的 completed 是交易提交點，不代表後續事件鏡像、生成看板與程序輸出已結束。

外部採集 reconcile 仍屬 M3；M2 不新增定期採集流程。
