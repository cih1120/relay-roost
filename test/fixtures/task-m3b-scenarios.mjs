import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readTask } from '../../skills/worktree-console/scripts/task-store.mjs';
import { protectOwnerRuns } from '../../skills/worktree-console/scripts/task-runs.mjs';
import { bindTask } from '../../skills/worktree-console/scripts/task-home.mjs';
const consoleFile = fileURLToPath(new URL('../../skills/worktree-console/scripts/console.mjs', import.meta.url));
const fakeHerdr = fileURLToPath(new URL('./worktree-console/fake-herdr.mjs', import.meta.url));
export const cases = ['completed+accepted 永不重複通知', 'acked 未驗收保留待驗收並清除星號', '全部子項完成同次更新父項並移至已完成', '舊 attempt 遲到報告只留歷史不重開完成項', '中斷後完成清除過期通知且驗收後不要求重開', '明確重開產生新 attempt 且重送不重播事件'];

// Every case runs in a Herdr console pane bound to its own task, the host path the Focus band polls.
// `before` is the Focus poll just before the case's transition and `after` the poll right after it.
export function scenario(index) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wtc-m3b-'));
  const host = path.join(home, 'host'); fs.mkdirSync(host);
  fs.writeFileSync(path.join(host, 'state.json'), JSON.stringify({ workspaces: [{ workspace_id: 'w', label: '驗證宿主' }], panes: [{ pane_id: 'w:console', workspace_id: 'w', tab_id: 'w:t0', cwd: home, foreground_cwd: home }], agents: [] }));
  const env = { ...process.env, CLAUDE_HOME: home, WORKTREE_CONSOLE_HOME: path.join(home, 'console'), WORKTREE_CONSOLE_TASKS_DIR: path.join(home, 'tasks'),
    HERDR_ENV: '1', HERDR_BIN: fakeHerdr, FAKE_HERDR_DIR: host, HERDR_SOCKET_PATH: path.join(home, 'herdr.sock'), HERDR_SESSION: 'test', HERDR_WORKSPACE_ID: 'w', HERDR_PANE_ID: 'w:console',
    CLAUDE_CODE_SESSION_ID: 'console-session', COMMANDER_REGISTRY_DIR: path.join(home, 'scenario-registry'), COMMANDER_RECEIPTS_DIR: path.join(home, 'receipts') };
  delete env.HERDR_TAB_ID;
  fs.mkdirSync(env.WORKTREE_CONSOLE_HOME);
  fs.writeFileSync(path.join(env.WORKTREE_CONSOLE_HOME, 'consoles.json'), JSON.stringify(['w:console']));
  fs.writeFileSync(path.join(env.WORKTREE_CONSOLE_HOME, 'focus.json'), JSON.stringify({ consoleSessions: ['console-session'] }));
  const cli = (...args) => { const result = spawnSync(process.execPath, [consoleFile, ...args], { env, encoding: 'utf8' }); assert.equal(result.status, 0, result.stdout + result.stderr); return result.stdout.trim(); };
  const poll = () => JSON.parse(cli('focus'));
  const focus = () => poll().taskBoard;
  // Under Herdr the text board lists a repository's sessions next to the task, so it needs one.
  const repo = path.join(home, 'repo');
  spawnSync('git', ['init', '-q', repo]);
  spawnSync('git', ['-C', repo, '-c', 'user.name=測試', '-c', 'user.email=test@example.com', 'commit', '-q', '--allow-empty', '-m', 'init']);
  const board = () => cli('board', '--repo', repo);
  cli('task-mode', 'enable', '--todo-graph');
  const root = JSON.parse(cli('task-new', '完成驗收任務')).task;
  bindTask(root, env);
  cli('task', 'item', 'add', '--id', 'group', '--title', '父項', '--group');
  cli('task', 'item', 'add', '--id', 'leaf', '--parent', 'group', '--title', '子項', '--criterion', '人工驗收');
  const submit = () => JSON.parse(cli('task', 'report', 'submit', '--item', 'leaf', '--reviewer', 'owner', '--evidence', 'result.md')).result.id;
  const accept = id => { cli('task', 'report', 'ack', '--id', id); cli('task', 'report', 'accept', '--id', id, '--by', 'owner'); };
  const withRun = (fields) => {
    const state = readTask(root);
    Object.assign(state, { questions: [], decisions: [], authorizations: [], lines: [], claims: [], runs: [{ itemId: 'leaf', attemptId: state.items[1].attemptId, specRevision: 1, executor: { host: 'synthetic', id: 'worker' }, owner: { host: 'synthetic', id: 'owner' }, mode: 'session-bound', startedAt: state.createdAt, ...fields(state) }] });
    fs.writeFileSync(path.join(root, 'task-state.json'), JSON.stringify(state));
    return state;
  };
  let before;
  if (index === 0) {
    const id = submit();
    before = poll();
    cli('task', 'report', 'accept', '--id', id, '--by', 'owner');
    withRun(state => ({ id: 'accepted-run', status: 'completed', endedAt: state.updatedAt, resultRef: 'runs/accepted-run/result.json' }));
  } else if (index === 1) {
    const id = submit();
    before = poll();
    cli('task', 'report', 'ack', '--id', id);
  } else if (index === 2) {
    const id = submit();
    before = poll();
    accept(id);
  } else if (index === 3) {
    const oldAttempt = readTask(root).items[1].attemptId;
    accept(submit()); cli('task', 'item', 'reopen', '--id', 'leaf', '--reason', '新範圍'); accept(submit());
    before = poll();
    cli('task', 'report', 'submit', '--item', 'leaf', '--attempt', oldAttempt, '--outcome', 'success');
  } else if (index === 4) {
    const state = withRun(() => ({ id: 'interrupted-run', status: 'interrupted', endedAt: null, resultRef: null, nextAction: '核對日誌並重開工作', pendingNotice: { runId: 'interrupted-run', status: 'interrupted', nextAction: '核對日誌並重開工作' } }));
    state.items[1].status = 'doing';
    fs.writeFileSync(path.join(root, 'task-state.json'), JSON.stringify(state));
    before = poll();
    const request = { commandId: '完成中斷工作', expectedRevision: state.revision, actor: { host: 'synthetic', id: 'worker' }, data: { id: 'interrupted-run', reportId: 'run-report', outcome: 'success', evidence: [], review: { reviewer: 'Morgan', revisitAt: '2099-01-01T00:00:00Z', nextAction: '核對交付' } } };
    const file = path.join(home, 'submit.json'); fs.writeFileSync(file, JSON.stringify(request));
    cli('task', 'run', 'submit', '--file', file); accept('run-report');
  } else {
    accept(submit());
    before = poll();
    const state = readTask(root);
    const request = { commandId: '明確重開', expectedRevision: state.revision, actor: { host: 'local', id: '驗收者' }, data: { id: 'leaf', reason: '新範圍' } };
    const file = path.join(home, 'reopen.json'); fs.writeFileSync(file, JSON.stringify(request));
    cli('task', 'item', 'reopen', '--file', file); cli('task', 'item', 'reopen', '--file', file);
  }
  const after = poll();
  return { home, root, env, cli, poll, focus, board, before, after, cleanup: () => fs.rmSync(home, { recursive: true, force: true }) };
}

// After the transition the host re-checks owner runs twice, as two later polls would, and the task is read again.
export async function settle(s) {
  const notifications = [];
  const host = { inspectRun() { throw new Error('已結束的執行不應再採集'); }, notify(notice) { notifications.push(notice); } };
  if (readTask(s.root).runs) for (let i = 0; i < 2; i++) await protectOwnerRuns(s.root, { host: 'synthetic', id: 'owner' }, host);
  s.cli('task', 'read');
  return { ...s, notifications, again: s.poll(), state: readTask(s.root) };
}

export async function unknownScenario() {
  const s = scenario(5);
  const state = readTask(s.root);
  Object.assign(state, { questions: [], decisions: [], authorizations: [], lines: [], claims: [], runs: [] });
  fs.writeFileSync(path.join(s.root, 'task-state.json'), JSON.stringify(state));
  const actor = { host: 'synthetic', id: 'worker' };
  const file = path.join(s.home, 'start.json');
  fs.writeFileSync(file, JSON.stringify({ commandId: '啟動待確認工作', expectedRevision: state.revision, actor, data: { id: 'unknown-run', itemId: 'leaf', executor: actor, mode: 'session-bound', owner: actor } }));
  s.cli('task', 'run', 'start', '--file', file);
  const notices = [];
  const host = { inspectRun: async () => 'unknown', notify: async notice => { notices.push(notice); } };
  await protectOwnerRuns(s.root, actor, host);
  await protectOwnerRuns(s.root, actor, host);
  assert.equal(notices.length, 1);
  return { ...s, payload: s.poll(), graph: JSON.parse(s.cli('task-todos', '--json')), state: readTask(s.root), notices };
}

// Two done items without a working line, each with an accepted but unacked report.
export function doneStarsScenario() {
  const s = scenario(5);
  s.cli('task', 'item', 'add', '--id', 'done-group', '--group', '--title', '完成大項');
  for (const id of ['first', 'second']) {
    s.cli('task', 'item', 'add', '--id', id, '--parent', 'done-group', '--title', `完成項 ${id}`, '--criterion', '人工驗收');
    const report = JSON.parse(s.cli('task', 'report', 'submit', '--item', id, '--reviewer', 'owner')).result.id;
    s.cli('task', 'report', 'accept', '--id', report, '--by', 'owner');
  }
  return { ...s, payload: s.poll() };
}
