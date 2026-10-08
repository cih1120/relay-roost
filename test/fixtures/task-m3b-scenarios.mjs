import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readTask } from '../../skills/worktree-console/scripts/task-store.mjs';
import { protectOwnerRuns } from '../../skills/worktree-console/scripts/task-runs.mjs';
const consoleFile = fileURLToPath(new URL('../../skills/worktree-console/scripts/console.mjs', import.meta.url));
export const cases = ['completed+accepted 永不重複通知', 'acked 未驗收保留待驗收並清除星號', '全部子項完成同次更新父項並移至已完成', '舊 attempt 遲到報告只留歷史不重開完成項', '中斷後完成清除過期通知且驗收後不要求重開', '明確重開產生新 attempt 且重送不重播事件'];
export function scenario(index) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wtc-m3b-'));
  const env = { ...process.env, CLAUDE_HOME: home, WORKTREE_CONSOLE_HOME: path.join(home, 'console'), WORKTREE_CONSOLE_TASKS_DIR: path.join(home, 'tasks') };
  for (const key of ['HERDR_ENV', 'HERDR_PANE_ID', 'HERDR_WORKSPACE_ID', 'HERDR_TAB_ID', 'COMMANDER_REGISTRY_DIR', 'COMMANDER_RECEIPTS_DIR']) delete env[key];
  const cli = (...args) => { const result = spawnSync(process.execPath, [consoleFile, ...args], { env, encoding: 'utf8' }); assert.equal(result.status, 0, result.stdout + result.stderr); return result.stdout.trim(); };
  cli('task-mode', 'enable', '--todo-graph');
  const root = JSON.parse(cli('task-new', '完成驗收任務')).task;
  cli('task', 'item', 'add', '--id', 'group', '--title', '父項');
  cli('task', 'item', 'add', '--id', 'leaf', '--parent', 'group', '--title', '子項', '--criterion', '人工驗收');
  const submit = () => JSON.parse(cli('task', 'report', 'submit', '--item', 'leaf', '--reviewer', 'Morgan', '--evidence', 'result.md')).result.id;
  const accept = id => { cli('task', 'report', 'ack', '--id', id); cli('task', 'report', 'accept', '--id', id, '--by', 'Morgan'); };
  let before;
  if (index === 4) {
    const state = readTask(root);
    Object.assign(state, { questions: [], decisions: [], authorizations: [], lines: [], claims: [], runs: [{ id: 'interrupted-run', itemId: 'leaf', attemptId: state.items[1].attemptId, specRevision: 1, executor: { host: 'synthetic', id: 'worker' }, owner: { host: 'synthetic', id: 'owner' }, mode: 'session-bound', status: 'interrupted', startedAt: state.createdAt, endedAt: null, resultRef: null, nextAction: '核對日誌並重開工作', pendingNotice: { runId: 'interrupted-run', status: 'interrupted', nextAction: '核對日誌並重開工作' } }] });
    state.items[1].status = 'doing';
    fs.writeFileSync(path.join(root, 'task-state.json'), JSON.stringify(state));
    before = JSON.parse(cli('focus')).taskBoard;
    const request = { commandId: '完成中斷工作', expectedRevision: state.revision, actor: { host: 'synthetic', id: 'worker' }, data: { id: 'interrupted-run', reportId: 'run-report', outcome: 'success', evidence: [], review: { reviewer: 'Morgan', revisitAt: '2099-01-01T00:00:00Z', nextAction: '核對交付' } } };
    const file = path.join(home, 'submit.json'); fs.writeFileSync(file, JSON.stringify(request));
    cli('task', 'run', 'submit', '--file', file); accept('run-report');
  } else if (index === 1) {
    const id = submit(); cli('task', 'report', 'ack', '--id', id);
  } else if (index === 3) {
    const oldAttempt = readTask(root).items[1].attemptId;
    accept(submit()); cli('task', 'item', 'reopen', '--id', 'leaf', '--reason', '新範圍'); accept(submit());
    cli('task', 'report', 'submit', '--item', 'leaf', '--attempt', oldAttempt, '--outcome', 'success');
  } else {
    const id = submit();
    if (index === 0) cli('task', 'report', 'accept', '--id', id, '--by', 'Morgan');
    else accept(id);
    if (index === 5) {
      before = JSON.parse(cli('focus')).taskBoard;
      const state = readTask(root);
      const request = { commandId: '明確重開', expectedRevision: state.revision, actor: { host: 'local', id: '驗收者' }, data: { id: 'leaf', reason: '新範圍' } };
      const file = path.join(home, 'reopen.json'); fs.writeFileSync(file, JSON.stringify(request));
      cli('task', 'item', 'reopen', '--file', file); cli('task', 'item', 'reopen', '--file', file);
    }
  }
  if (index === 0) {
    const state = readTask(root);
    Object.assign(state, { questions: [], decisions: [], authorizations: [], lines: [], claims: [], runs: [{ id: 'accepted-run', itemId: 'leaf', attemptId: state.items[1].attemptId, specRevision: 1, executor: { host: 'synthetic', id: 'worker' }, owner: { host: 'synthetic', id: 'owner' }, mode: 'session-bound', status: 'completed', startedAt: state.createdAt, endedAt: state.updatedAt, resultRef: 'runs/accepted-run/result.json' }] });
    fs.writeFileSync(path.join(root, 'task-state.json'), JSON.stringify(state));
  }
  const payload = JSON.parse(cli('focus'));
  const output = cli('task-todos', '--timeline');
  const read = JSON.parse(cli('task', 'read'));
  assert.equal(payload.taskBoard.revision, read.revision);
  assert.match(output, new RegExp(`revision ${read.revision}`));
  const graph = JSON.parse(cli('task-todos', '--json'));
  assert.equal(graph.revision, payload.taskBoard.revision);
  assert.equal(graph.taskId, payload.taskBoard.taskId);
  assert.equal(payload.taskBoard.key, fs.realpathSync(root));
  assert.equal(graph.tree[0].children[0].status, readTask(root).items[1].status);
  const state = readTask(root);
  if (index === 1) { assert.match(output, /待驗收/); assert.doesNotMatch(output, /★/); assert.equal(state.items[1].status, 'review'); }
  else if (index === 5) { assert.equal(state.items[1].status, 'queued'); assert.equal(state.events.filter(event => event.command === 'item reopen').length, 1); assert.notEqual(state.items[1].attemptId, state.reports[0].attemptId); assert.doesNotMatch(output, /★/); }
  else { assert.deepEqual(state.items.map(item => item.status), ['done', 'done']); assert.equal(payload.taskBoard.sections[0].label, '已完成'); assert.doesNotMatch(output, /待驗收|核對日誌並重開/); }
  if (index === 3) assert.equal(state.reports.at(-1).history, true);
  if (index === 4) { assert.match(before.problems.join('\n'), /執行中斷/); assert.equal(state.runs[0].pendingNotice, undefined); assert.deepEqual(payload.taskBoard.problems, []); }
  return { home, root, env, cli, payload, before, state, cleanup: () => fs.rmSync(home, { recursive: true, force: true }) };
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
  const payload = JSON.parse(s.cli('focus'));
  const graph = JSON.parse(s.cli('task-todos', '--json'));
  assert.equal(graph.revision, payload.taskBoard.revision);
  assert.equal(graph.runAlerts[0].id, 'unknown-run');
  assert.equal(readTask(s.root).items[1].status, 'doing');
  return { ...s, payload, state: readTask(s.root), notices };
}
