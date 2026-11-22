// No Node imports: the focus mod loads this too, and its sandbox has no Node modules.
// Each variable wins over the next; the default never falls back to worktree-console's old directories.
// RELAY_ROOST_HOME alone moves the activity log too, so one variable keeps a check or a second install off the real state.
export const dataHome = (env, home) => env.RELAY_ROOST_HOME || env.WORKTREE_CONSOLE_HOME || `${home}/.config/relay-roost`;
export const logHome = (env, home) => env.RELAY_ROOST_LOG_DIR || env.WORKTREE_CONSOLE_LOG_DIR || (env.RELAY_ROOST_HOME ? `${env.RELAY_ROOST_HOME}/log` : `${home}/.relay-roost`);

const quote = (p) => `'${p.replaceAll("'", "'\\''")}'`;

// One line for someone upgrading from worktree-console whose state still sits in the old directory.
export function legacyHint(env, home, exists) {
  if (env.RELAY_ROOST_HOME || env.WORKTREE_CONSOLE_HOME) return null;
  const now = dataHome(env, home);
  const old = `${home}/.config/worktree-console`;
  if (exists(now) || !exists(old)) return null;
  const logNow = logHome(env, home);
  const logOld = `${home}/.worktree-console`;
  const moveLog = !env.RELAY_ROOST_LOG_DIR && !env.WORKTREE_CONSOLE_LOG_DIR && exists(logOld) && !exists(logNow);
  const link = `ln -s ${quote(old)} ${quote(now)}${moveLog ? ` && ln -s ${quote(logOld)} ${quote(logNow)}` : ""}`;
  // RELAY_ROOST_HOME alone would put the log in <old>/log, so the variable route always names the old log when there is one.
  const keepLog = !env.RELAY_ROOST_LOG_DIR && !env.WORKTREE_CONSOLE_LOG_DIR && exists(logOld);
  const vars = `RELAY_ROOST_HOME=${quote(old)}${keepLog ? ` RELAY_ROOST_LOG_DIR=${quote(logOld)}` : ""}`;
  return `提示：設定在舊位置 ${old}，relay-roost 改讀 ${now}。要沿用就設 ${vars}，或執行 ${link}。`;
}
