# 關於這個 fork

這是 [chriskang0917/worktree-console](https://github.com/chriskang0917/worktree-console) 的個人 fork。

## 致謝

worktree-console 的核心設計與構想皆出自 [Chris Kang](https://github.com/chriskang0917)：以一個 Claude Code session 作為中控台，在 Orca／herdr 中管理所有 worktree 與 session，由 watcher 主動回報、透過專注模式一鍵回答，以及將看板、狀態蒐集與指令傳送交由腳本處理，以節省 token。這個 fork 建立在他的作品之上，感謝他以 MIT 授權公開分享。

## 為什麼要 fork

我的工作方式是由一個「總指揮」session 負責一個任務，協調數個 worker session；同一台機器上通常有多個任務及各自的總指揮同時運作。這與原專案「一個中控台管理整台機器的所有 session」的設計前提不同，因此以個人 fork 調整任務範圍，而不直接改動原專案。規劃的改動包括：

- **任務範圍的 session 管理**：中控台只管理所屬任務，不介入其他任務的總指揮與 worker。
- **任務導向的工作看板**：依任務資料夾呈現狀態分區、未核對回報與「本視窗」。
- **總指揮專用的保溫、Ping 與 handoff**：作為新功能加入，不改動原專案的 keepalive 與自動 handoff 策略。
- **待辦時間軸**：以類似 git 線圖的方式列出交給總指揮的待辦，區分大待辦與小待辦，並以狀態圖示標示進度。
- **狀態圖示動畫**：以花開動畫呈現工作中的狀態。
- **配色與樣式**：調整為符合我終端機環境的配色與視覺風格。

這些改動以獨立的小模組為原則，避免改動原專案的預設行為。

## 回饋原專案

上游候選先由 Morgan 檢查實際畫面，明確要求後才直接提出小 PR，不先開 issue。第一支候選為預設關閉的任務清單與文字線圖：共用精簡 schema、交易、完成傳播、直接報告、建立／選取入口、文件模板與 task-writing；不需要 commander、runs／claims 或 Herdr pane。Focus 線圖與 Markdown 預覽匯入另切後續 PR。session scope、總指揮操作、台帳與精確窄欄限制仍留 fork。這個 fork 不代表原專案的立場或發展方向；原專案的問題與建議，請以原專案為準。

---

# About this fork

This is a personal fork of [chriskang0917/worktree-console](https://github.com/chriskang0917/worktree-console).

## Acknowledgments

The core design and ideas of worktree-console are [Chris Kang](https://github.com/chriskang0917)'s work: using one Claude Code session as a console to manage all worktrees and sessions in Orca / herdr, proactive watcher reports, one-key answers in focus mode, and scripts for the board, status collection, and command delivery to save tokens. This fork builds on his work. Thank you, Chris, for sharing it under the MIT License.

## Why a fork

In my workflow, one commander session coordinates several worker sessions for one task, with multiple tasks and their commanders running on the same machine. This differs from upstream's premise of one console managing every session on the machine. A personal fork accommodates that task scope without changing the original project. The planned changes are:

- **Per-task session scope**: the console manages only its own task, leaving other tasks' commanders and workers alone.
- **A task-aware board**: status sections, unverified reports, and a “this window” view organized around my task folders.
- **Commander-only keep-warm, Ping, and handoff**: added as new features without changing upstream's keepalive and automatic handoff strategy.
- **A todo timeline**: todos handed to the commander, drawn like a git graph, split into large and small items, with status icons showing progress.
- **Animated status icons**: a blooming animation for the working state.
- **Colors and styling**: a palette and visual style that match my terminal setup.

These changes are intended as small, separate modules that avoid changing upstream defaults.

## Contributing upstream

Morgan checks the actual UI first; small upstream PRs are proposed directly only after her explicit request, without opening an issue first. The first candidate is an opt-in task list and text graph: reduced shared schema, transactions, completion propagation, direct reports, create/select entry, document template and task-writing skill, with no commander, runs/claims or Herdr pane prerequisite. Focus graphs and previewed Markdown imports are separate later PRs. Session scope, commander actions, ledgers and strict narrow-column limits stay fork-only. This fork does not speak for upstream or represent its direction; please refer to the original project for upstream questions and suggestions.
