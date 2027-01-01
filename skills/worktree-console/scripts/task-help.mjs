// Printed by `console.mjs task --help`, before any task lookup, so it works without a binding.
export const TASK_HELP = `用法：console.mjs task <指令> [選項] [--dir <任務資料夾>]（herdr 分頁沒給 --dir 時用本分頁綁定的任務）
每個寫入指令印一行 JSON；結束碼 2 表示已提交但產生畫面失敗，不要重試。完整說明：skills/task-writing/SKILL.md。

讀取
  status [--line <線名或 id>] [--ids] [--expand] [--handoff <交接檔>] 列出完整排隊及歷史答覆用 --expand，唯讀核對舊版用 --handoff（給擁有者的固定「狀況」範本，唯讀，原樣貼出；--ids 給總指揮自己看編號）
  handoff-doc（交接照抄用：題目卡與代號、policy 的不做、在途外派、自己在做／在等／等驗收、有效授權、排隊預覽；唯讀）| brief [--since <ISO 時間>]（主動回報範本，預設最近一小時；唯讀）
  read | validate | digest [--section <名稱>] | snapshot | reconcile | notes-sync | outward list
  sweep [--class <類別>]（列出過時項目、不完整或過時的題目與處置指令，只讀）
  archive [--yes]（把已結案題目與讀取用不到的舊事件搬到 history/；預設只預覽）
項目（小項一定掛在大項底下）
  item add --title <名稱> --criterion <完成條件> --next <下一步> (--parent <大項>|--group-title <新大項名稱> [--continues <舊大項>…]) [--id <id>]
  item add --title <大項名稱> --group（只建空大項；沒帶 --criterion 也沒帶 --group 會被拒絕）
  item update --id <id> [--title <名稱>] [--next <下一步>] [--line <線 id>|--no-line]
  item start --id <id> [--next <下一步>] [--undo] | item move --id <id> --order <n> [--parent <群組>]
  item cancel|item reopen --id <id> --reason <理由> | item wait|item park|item resume --id <id>
  item cancel --id <舊小項> --into <接手的小項> [--reason <理由>]（兩件併一件：完成條件一起搬過去；接手的要是還沒交件的小項）
  item regroup [--yes]（一次性：把沒掛大項的未完成小項歸進大項；預設只預覽）
  item supersede --from <舊大項>… --into <新大項> [--merge <小項>…] [--move <小項>…] [--yes]（預設只預覽；指定覆寫自動判斷）
報告與驗收
  report submit --item <id> --evidence <報告路徑> --reviewer <commander|owner>
  report accept --id <報告> --by <角色> | report reject --id <報告> --reason <未達條件> | report ack [--settled]
  report withdraw --id <報告> --reason <理由>（要驗的版本還在改：撤回，等新版再交）
  report accept --round <大項> --by owner（整輪：大項底下等擁有者驗的報告一次收）；面板按的加 --via panel；擁有者核准合併的：--via merge --authorization <授權>（合併即驗收）；總指揮代驗等擁有者驗的純文字報告：--by commander --via proxy --authorization <scope proxy-accept 的授權>（狀況另列「總指揮代驗」3 天）
  item close --id <小項> --evidence <commit|網址|絕對路徑> [--summary <結果>]（只限 verifier 是 commander 的小事；建項時 --verifier commander）
外派（fork）
  run start --item <id> --label <名稱> --executor <host:id> --mode independent --next <下一步> [--new-item --title <名稱> --criterion <條件> (--parent <大項>|--group-title <新大項> [--continues <舊大項>…])]
  run submit --id <run> --executor <host:id> --outcome success|partial|failed --evidence <路徑> --reviewer <角色> [--summary <摘要>]
  run abort --id <run> --reason <理由> | run launch --id <run>
  claim reconcile --id <claim> (--confirm|--void --authorization <id>)
問題、決定、授權（fork）
  question ask --subject <問題本身> --text <完整題目> --situation <現況> (--option <選項> --consequence <選了會怎樣>)… [--recommend <選項>] --if-unanswered <不回答的話> [--item <等這題的項目 id>]… [--source <出處>]
    （四項缺一就拒收；格式見 skills/task-writing/fork-writing.md「題目卡」）
  question answer --id <題> --answer <答案> | question withdraw --id <題> --reason <為什麼不問了>
  decision record --text <決定> --source <出處> (--item <去做的項目 id>…|--no-work <為什麼不用做>|--sequence <排隊子項 id>…依已確認順序) [--supersedes <id>]
    （出自擁有者的決定三選一必填，否則 DECISION_UNLINKED；question answer --decision 沒給時用該題連的項目）
  authorization record --text <內容> --source <出處> [--expires <ISO 時間>] | authorization use|authorization revoke --id <id>
  --source-ref [<session>:]<last|last-N|~片段|訊息 uuid> 代替 --source（decision／authorization record、question ask、item add、run start）：
    從 transcript 抓擁有者原話或選單回答全文存進出處，輸出只回 "source":"前 40 字"；工具結果、通知、中控台轉送、子代理會被拒（SOURCE_NOT_HUMAN）
  outward settle --id <id> (--item|--report|--authorization <id>|--none <理由>)
一次寫多筆（fork）
  batch --file <ops.json|-> [--id <批次 id>]：內容是 [{"op":"item add","parent":"g1","title":"…",…}, …]，鍵就是上面的旗標名（去掉 --）
    整批一次寫入，任何一筆失敗就全部不寫並指出第幾筆；"$N" 代表第 N 筆（從 0 起）建立的 id；同一 --id 重送不會寫兩次
    可用：item add|update|move|start|cancel|reopen|wait|park|resume|close、decision record、question ask|answer|withdraw、run start|submit|abort、
          report submit|accept|reject|ack|withdraw、authorization record|use|revoke、line add、rename（預覽、run launch、交棒仍要單筆）
工作線與標題（fork）
  line add --label <名稱> [--worktree <路徑>] | line close --id <線> [--yes] | line reopen --id <線> | rename --title <標題>
清理（console.mjs 頂層指令，不是 task 子指令）
  task-clean [--dir <任務>] [--json]（預設只預覽）| task-clean --yes | task-clean --restore <清理編號>
  task-clean --own [--yes] | task-clean --approve（同意 watcher 自動清理）
總指揮按鈕（console.mjs 頂層指令，只有綁定本任務的總指揮視窗能用）
  commander-say --text status|continue|align|tidy（送「狀況」／「繼續」／整理文件與清舊線的觸發語，只收這幾個）
  commander-recommend --id <題>（用第一個待決題的建議選項回答；沒有建議或題目已變更就拒絕）
`;
