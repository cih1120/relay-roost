# 取暱稱（`待取暱稱：…`）

| 指令 | 用途 |
| --- | --- |
| `console.mjs nickname --repo R <branch 或代號> <暱稱>` | 存中控台替 worktree 取的暱稱（3～5 個英文小寫字母）：`[<暱稱>] 已存暱稱：<branch>（<repo>）`；格式不對印 `[<暱稱>] 暱稱要 3～5 個英文小寫字母`、跟任何 repo 已有的暱稱或代號撞名印 `[<暱稱>] 暱稱已被使用，請換一個`，都 exit 1；這個 worktree 的 session 被別的任務認領時同樣拒絕（和封存一樣是範圍內的變更） |

沒票也沒暱稱的 worktree（同票同 repo 有多個 worktree 時括號裡那段也是）由中控台替它取暱稱：`board`、`after-send`、watcher 回報最後出現 `待取暱稱：<branch>（<repo>）、…` 時，這一輪先替每個 branch 取一個 3～5 個英文小寫字母、念得出意思的暱稱（例如 `feat/backend-api-request-comment` → `cmnt`），用 `console.mjs nickname` 存下（撞名就換一個再存），不必告訴使用者，存好再處理其他事。暱稱存在 `~/.config/relay-roost/nicknames.json`，之後看板、卡片、回報、`/focus-show` 都用它當代號（同票同 repo 是 `<票號>(<暱稱>)`），不加 repo 前綴；還沒取名前代號是拿掉類型前綴、截到 8 格加「…」的 branch（例如 `backend…`）。指揮時打暱稱、截短代號或完整 branch 名稱都認得。
