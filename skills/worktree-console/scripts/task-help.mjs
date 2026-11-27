// Printed by `console.mjs task --help`, before any task lookup, so it works without a binding.
export const TASK_HELP = `用法：console.mjs task <指令> [選項] [--dir <任務資料夾>]（herdr 分頁沒給 --dir 時用本分頁綁定的任務）
每個寫入指令印一行 JSON；結束碼 2 表示已提交但產生畫面失敗，不要重試。完整說明：skills/task-writing/SKILL.md。

讀取
  status [--line <線名或 id>]（給 Morgan 的固定「狀況」範本，唯讀，原樣貼出）
  read | validate | digest [--section <名稱>] | snapshot | reconcile | notes-sync | outward list
  sweep [--class <類別>]（列出過時項目與處置指令，只讀）
  archive [--yes]（把已結案題目與讀取用不到的舊事件搬到 history/；預設只預覽）
項目（小項一定掛在大項底下）
  item add --title <名稱> --criterion <完成條件> --next <下一步> (--parent <大項>|--group-title <新大項名稱> [--continues <舊大項>…]) [--id <id>]
  item add --title <大項名稱> --group（只建空大項；沒帶 --criterion 也沒帶 --group 會被拒絕）
  item update --id <id> [--title <名稱>] [--next <下一步>] [--line <線 id>|--no-line]
  item start --id <id> [--next <下一步>] [--undo] | item move --id <id> --order <n> [--parent <群組>]
  item cancel|item reopen --id <id> --reason <理由> | item wait|item park|item resume --id <id>
  item regroup [--yes]（一次性：把沒掛大項的未完成小項歸進大項；預設只預覽）
  item supersede --from <舊大項>… --into <新大項> [--merge <小項>…] [--move <小項>…] [--yes]（預設只預覽；指定覆寫自動判斷）
報告與驗收
  report submit --item <id> --evidence <報告路徑> --reviewer <commander|owner>
  report accept --id <報告> --by <角色> | report reject --id <報告> --reason <未達條件> | report ack [--settled]
  report accept --round <大項> --by Morgan（整輪：大項底下等她驗的報告一次收）；面板按的加 --via panel
  item close --id <小項> --evidence <commit|網址|絕對路徑> [--summary <結果>]（只限 verifier 是 commander 的小事；建項時 --verifier commander）
外派（fork）
  run start --item <id> --label <名稱> --executor <host:id> --mode independent --next <下一步> [--new-item --title <名稱> --criterion <條件> (--parent <大項>|--group-title <新大項> [--continues <舊大項>…])]
  run submit --id <run> --executor <host:id> --outcome success|partial|failed --evidence <路徑> --reviewer <角色> [--summary <摘要>]
  run abort --id <run> --reason <理由> | run launch --id <run>
  claim reconcile --id <claim> (--confirm|--void --authorization <id>)
問題、決定、授權（fork）
  question ask --text <題目> --option <選項>… [--recommend <選項>] [--item <id>] [--source <出處>] | question answer --id <題> --answer <答案>
  decision record --text <決定> --source <出處> [--supersedes <id>]
  authorization record --text <內容> --source <出處> [--expires <ISO 時間>] | authorization use|authorization revoke --id <id>
  outward settle --id <id> (--item|--report|--authorization <id>|--none <理由>)
工作線與標題（fork）
  line add --label <名稱> [--worktree <路徑>] | line close --id <線> [--yes] | line reopen --id <線> | rename --title <標題>
清理（console.mjs 頂層指令，不是 task 子指令）
  task-clean [--dir <任務>] [--json]（預設只預覽）| task-clean --yes | task-clean --restore <清理編號>
  task-clean --own [--yes] | task-clean --approve（同意 watcher 自動清理）
總指揮按鈕（console.mjs 頂層指令，只有綁定本任務的總指揮視窗能用）
  commander-say --text status|continue（送「狀況」／「繼續」，只收這兩個）
  commander-recommend --id <題>（用第一個待決題的建議選項回答；沒有建議或題目已變更就拒絕）
  commander-next（在旁邊開下一任總指揮，讀正式與滾動交接較新的那份；本任不關）
`;
