# 送字進子 session：`console.mjs send`

| 指令 | 用途 |
| --- | --- |
| `console.mjs send --terminal H --tag T -- <文字>` | 把文字送進子 session 並讀畫面確認：`[T] 已送出`、`[T] 已送出（排隊中）`、`[T] 已送出（已按 Esc 退回對話後重送）`；子 session 執行中卻還沒在畫面上看到那句時印未確認狀態 `[T] 已送出（子 session 執行中，畫面上還沒看到這句，等它停下再確認）` 並 exit 0；未送達印 `[T] 未送達：<原因>` 加畫面最後幾行並 exit 1 |

不直接用 `orca terminal send`：它回 `accepted:true` 只代表 Orca 收下，子 session 停在 `/workflows` 這類檢視頁時文字會被吃掉。腳本送出後讀畫面：那句話已進對話或排隊中才算送達；子 session 執行中（畫面有轉圈行、Orca 回報不是停下，或查不到狀態都算）卻沒看到那句時，一律不送 Esc（執行中按 Esc 會中斷工作）、不重送，回報未確認（exit 0，算送出成功，照 `ticket-console.md`〈指揮〉第 6 步接著跑）；子 session 已停下時，畫面不是一般對話（看不到輸入框或認出檢視頁）就送 Esc 退回對話重送一次；一般對話畫面卻沒看到（可能被收成 `Pasted text`）不送 Esc、不重送，直接回報未送達。未送達不自行再送。

`<handle>` 與 `<tag>` 用 `resolve` 查；子 session 開著選單或授權畫面時不用 `send`，照 `ticket-console.md`〈指揮〉第 3 步。
