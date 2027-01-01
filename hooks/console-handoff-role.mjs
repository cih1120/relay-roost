// Fork-only: what a handed-off console tells its successor depends on the console's task binding,
// not on having been registered once. An unbound console must never pass on the global role.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { readCommanderScope } from "../skills/worktree-console/scripts/commander-scope.mjs";
import { dataHome } from "../skills/worktree-console/scripts/state-dirs.mjs";
import { ownerName } from "../skills/worktree-console/scripts/owner-name.mjs";

function registered(handle, env) {
  if (!handle) return false;
  const home = dataHome(env, os.homedir());
  try {
    const list = JSON.parse(fs.readFileSync(path.join(home, "consoles.json"), "utf8"));
    return Array.isArray(list) && list.includes(handle);
  } catch { return false; }
}

// kind: "none" (not a registered console), "bound" (registered and bound to `task`), "global" (registered, no usable task).
// `task` is the pane's own bound task whatever the kind, so a bound non-console can be followed by its successor.
export function consoleRoleFor({ handle, sessionId, env = process.env } = {}) {
  const scope = readCommanderScope({ env, sessionId });
  const task = scope.reason ? null : scope.task;
  if (!registered(handle, env)) return { kind: "none", task };
  return task ? { kind: "bound", task } : { kind: "global", task: null };
}

export const quote = (s) => (/^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`);

export function boundConsoleText(task, consoleScript) {
  return `你是任務 ${task} 的 worktree-console 中控台，只管這個任務：讀完後先執行 \`node ${quote(consoleScript)} task-bind ${quote(task)}\`（印出的路徑要等於 ${task}；失敗或不同就停下回報，不要啟動中控台），再載入 relay-roost:worktree-console skill，跑 \`node ${quote(consoleScript)} takeover --dir ${quote(task)}\`（有筆記資料夾就加 --notes），照它的收據與接手卡做，取代〈硬需求與啟動〉其他步驟，收據要你掛 watcher 時加 --takeover（不在 Herdr 或 Rex 分頁就照〈硬需求與啟動〉啟動，第 5 步的看板與封存清單只自己讀、不要貼，第 6 步掛 watcher 時直接加 --takeover）。第一則回覆約 25 行內：有要 ${ownerName()} 打的 \`/rename\` 放第一行，再來是等 ${ownerName()} 的事與在跑的工作線，不貼整張看板。`;
}

export const GLOBAL_CONSOLE_TEXT = "舊 session 登記過 worktree-console 中控台但沒有綁任務，這次交棒不自動接手中控台：除非交棒說明或使用者明確要你當全機中控台，否則不要載入 worktree-console skill、不要掛 watcher。";
