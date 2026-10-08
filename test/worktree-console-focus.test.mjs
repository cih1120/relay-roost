import "./fixtures/isolate-env.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const run = spawnSync("claude", ["plugin", "test", root], { cwd: root, encoding: "utf8" });
const out = `${run.stdout ?? ""}${run.stderr ?? ""}`;

test("claude plugin test runs every mod test and none fail", () => {
  assert.equal(run.error, undefined, "claude CLI is needed to run the mod tests");
  assert.equal(run.status, 0, out);
});

for (const name of [
  "新權威 handoff 確認清除按鈕舊失敗",
  "empty pane: every tab says 目前沒有符合條件的 session, never a bare 目前沒有",
  "empty pane: a round frame as wide as the pane, a blank line above and below grey text, 5 rows tall",
  "empty pane: the text sits in the middle of the frame at 80 and 144 columns, the two sides at most one column apart",
  "專注帶在 36、46、80 格保留身分問題操作，窄版移除佇列熱鍵",
  "帶的長問題只佔一列，低高度依序移除佇列底板框線",
  "寬版低高度隱藏佇列仍可按數字選取",
  "帶隱藏後任務分頁仍以目前 B 為首要，不改選第一列 A",
  "寬版第六與第七佇列都有數字鍵並選取正確項目",
  "首要待回答每 900 毫秒換形，其他固定且沒有可見動畫就停止",
  "待回答換形與待授權呼吸分開，工作與警示靜止且所有圖標一格",
  "寬版佇列截短名稱保留編號後綴，放不下以剩餘數量提示",
  "帶上首要待回答換形時，其他等待與所有工作列保持固定",
  "band keys: 1–5 switch to that question and print it, 8 (延後處理) sends it behind the queue and prints the next, 9 (顯示問題) and the nickname print the one on screen, 0 opens the pane with the keyboard",
  "the pane follows the band while it is open: a switch, a defer or a new question on the band reorders 待回覆 at once",
  "band 8 with text in the prompt: the text goes on as typed and nothing is deferred",
  "band: 8 only ever defers, even for a card that still carries old habit or prefill data; nothing goes into the prompt box",
  "cards: no 你通常會回 line on any tab, even for a card that carries habit data; no 要記住 or 看不懂 line anywhere in the pane",
  "the console's prompt hint ends with 「執行中 N  回覆完畢 M」 after auto mode on: archived not counted, zeros written, kept fresh by the poll",
  "outside Orca, or in a session that is not the console, nothing is drawn",
  "「狀態」 opening the pane toasts 「memory.md 有 N 條看不懂」 only when memory.md has such entries; nothing in the pane",
  "an announce is printed once though polls repeat it, then reported with focus-shown; the poll carries the session id",
  "漏印重送: a /focus-show the console drops (it answers without the report) is not reported as shown and goes again on the next poll; printed once, then focus-shown once",
  "漏印重送三次提示 9 查看問題，仍重送直到確認成功",
  "漏印後可明確查看問題，確認已印後輪詢不再重送",
  "漏印重送: a rejected /focus-show is never reported as shown; it is tried every poll and after 3 tries the toast says focus-show is missing",
  "漏印重送: 回完答案後 60 秒內同一 session 又出題 while the console is still on its turn; /focus-show <代號> <編號> of the new stop is sent again and printed once",
  "精簡卡一般兩列、無問題一列，只有選中展開且選取不投遞",
  "密集清單一列且選取不改列表高度，偏好存在 plugin 而非任務",
  "任務列保留授權、線完成與過期，完成收合可展開並保留星數",
  "圖例首次展開、只列目前狀態族且靜態，收合與密度可從 plugin 保存載入",
  "已保存的密集與圖例收合跨 session 載入，不再次自動展開",
  "所有動畫影格一格，事件一次後停格，授權錯誤未連不冒充完成",
  "首要待回答與 handoff 可同時動，其他等待和所有工作靜止",
  "完成事件只在明確報告轉完成播一次，poll 與切頁不重播",
  "80／46／36 欄一般與密集任務列保留星數時間與卡點，列表不超寬",
  "新到首次載入不播、可見新項播一次，失去名額與切頁不補播",
  "密集共用詳情固定高度，長問題與 options 能翻頁讀完整，選取另一筆回首段且不投遞",
  "切換實體任務首次載入不冒充新到；同 session 換 stop 身分也不冒充新到",
  "清單方向鍵不投遞，v 進出操作後 ring 可翻上下段、查看與取消封存",
  "非待回覆明確查看不切帶，待回覆查看先切帶；pane 與 band 佇列編號指同一 session",
  "超過十筆可方向鍵抵達第十一筆並揭露，捲出數字仍註冊；wheel 與 Page 保持窗口和邊界",
  "任務 viewport 扣除詳情操作列，窗外授權不畫、不佔動畫，捲入才呼吸",
  "同次 poll 線完成且 worker 離線仍播完成，不播新到",
  "一般無問題列與詳情保留最後動態，36／46／80 欄所有狀態影格不超寬",
  "一般 session 工作列捲動與切頁仍靜止，窄版封存授權仍可操作",
  "任務看板有無切換與預設頁，前三題截斷及 notice problems 摘要呈現，切頁停鐘恢復",
  "總指揮狀態依送出中、失敗、成功、忙碌、過期、期限排序",
  "密集尾頁保留 footer，重繪不改變窗口",
  "密集圖例以可見的工作、已回覆與異常三列配置，裁切工作不佔動畫且無可見工作停鐘",
  "方向鍵捲入另兩個狀態圖例後，最終容量仍揭露第七筆並顯示其詳情",
  "操作提示在 36／46／80 欄保留回清單與兩次關閉且不超內寬",
  "只有工作或異常可見不開動畫，motion false 停止首要授權",
  "首要授權圖標呼吸而詞不變，帶與卡同拍且每週期只重繪兩次",
  "首要題在畫面外仍讓所有可見授權共拍呼吸，窄版密集與停用動態一致",
  "兩則新到只閃第一則，授權新到結束後從亮拍開始呼吸",
  "固定操作列每個分頁可見，清單捲到底不移動，80 與 79 欄分行",
  "總指揮無 p h 快捷鍵，ring Enter 和點擊可操作且停用不入輪替",
  "permission 工作線是首要時只有圖標變暗，換到待回答從實心開始",
  "本視窗十一種狀態固定按鈕位置，路徑留檔名且截斷失敗只通知一次",
  "綁定任務只有工作線與待辦兩分頁：選中分頁以牆與 ⋄ 圍住，未選分頁保留同寬，切換不移動標籤",
  "待辦分頁：摘要數字粗、詞淡，80 欄未核對數靠右且不留「·」，較窄只寫需要處理的詞",
  "待辦分頁：群組以樹最急狀態著符號，子項在父項下、完成子項收起只留未核對，超過四項顯示還有 N 項",
  "待辦分頁：已完成 N 項與時間線 · N 數字粗，展開已完成列出完成群組，時間線預設收起、展開只列最近 20 筆",
  "待辦分頁：↑↓ 依畫面順序走群組、還有、已完成與時間線並停在兩端",
  "工作線：待決框標題 ⋄ 待決 · N 數字粗，區段標題 ⋄ 字樣加 ╌ 線，項目列先接線再放自己的狀態符號",
  "任務模式圖例列出魔改版符號與分頁標記，不留舊的 ◆ ◇ ★ ○ ▶",
  "dock 放不下時 ↑↓ 揭露待辦最後一列與時間線、工作線最後一張卡，操作列留在原處",
  "只有取消或放棄的任務仍有可展開的已完成入口",
  "還有 N 項依整棵子樹判斷，每一層都套用完成收合與數量上限",
  "待辦分頁不提供 v 操作，焦點在列與底部按鈕間來回不卡住",
  "圖例在工作線與待辦都排在視窗下方不壓到列，按 l 打開後立刻可見",
  "工作線列尾與待辦同欄：80 欄 n/m 項止於第 70 欄、時間止於第 79 欄，46 欄時間靠右、n/m 項另起一行",
  "項目列與選中卡詳情都不列預設下一步、空 worktree／session 與無理由停泊，已取消接在標題後",
  "標頭不列 revision，右上寫「更新 HH:MM」且「更新 」淡色",
  "46 欄浮動面板分頁固定在上、操作列固定在下，中間內容自己捲",
  "單卡高於視窗時 80 與 46 欄都能用 ↓、wheel 讀到尾端詳情，v 能揭露查看問題",
  "工作線沒有 session 的項目不提供 v 操作，操作消失時自動回清單",
  "時間線展開 20 筆時 ↑↓ 走到最後一筆並以選取底色標出",
  "總指揮模式下超高 session 卡在中間、最後與封存雙操作時，↓ 先讀完卡再換卡或到總指揮按鈕",
  "待辦摘要永遠一列：放不下時依序拿掉待驗收、未核對、待回答等字，保留符號與數字",
  "46 欄短面板圖例放不下時接在內容後一起捲：l 跳到圖例首列、↓ 讀完圖例、再按 l 回到原選取列，80 欄仍固定在下",
  "全部完成只剩未核對時，待辦摘要連「沒有未完成項目」一起算寬度，80 與 46 欄都一列",
  "短面板從非末列按 l 跳到圖例後，↓ 讀完圖例、↑ 回原列、再按 l 回到原選取列，選取不動",
  "密集詳情與有 session 的卡也不列預設下一步、空 worktree／session 與無理由停泊",
  "讀圖例時按 d 回到清單，↓ 換到下一項",
  "讀圖例時 poll 拿掉選取列，工作線與待辦都結束閱讀並從新選取列以 ↓ 換列",
  "待辦讀圖例時背景工作線選取消失，不打斷閱讀；工作線讀圖例時背景待辦選取消失亦同",
]) {
  test(`focus pane mod test passes: ${name}`, () => {
    assert.ok(out.includes(`(pass) ${name}`), out);
  });
}
