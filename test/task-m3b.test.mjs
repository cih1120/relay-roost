import "./fixtures/isolate-env.mjs";
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { scenario, cases, unknownScenario } from './fixtures/task-m3b-scenarios.mjs';
import { spawnSync } from 'node:child_process';
import { protectOwnerRuns } from '../skills/worktree-console/scripts/task-runs.mjs';
import { readTaskFolder } from '../skills/worktree-console/scripts/task-board.mjs';
import { taskBoardModel } from '../skills/worktree-console/scripts/task-view.mjs';
for (const [index, name] of cases.entries()) test(`M3b CLI ${name}`, async t => {
  const s = scenario(index); t.after(s.cleanup);
  const board = s.cli('board');
  assert.match(board, new RegExp(`revision ${s.state.revision}`));
  if (index === 1) {
    assert.match(board, /待驗收/);
    assert.doesNotMatch(board, /★ \d+ 份回報/);
    assert.equal(s.payload.taskBoard.sections[0].key, 'review');
  }
  if (index === 4 || index === 0) {
    const notifications = [];
    const host = { inspectRun() { throw new Error('已完成不應採集'); }, notify(notice) { notifications.push(notice); } };
    await protectOwnerRuns(s.root, { host: 'synthetic', id: 'owner' }, host);
    await protectOwnerRuns(s.root, { host: 'synthetic', id: 'owner' }, host);
    assert.deepEqual(notifications, []);
  }
  assert.deepEqual(JSON.parse(s.cli('focus')).taskBoard.timeline, s.payload.taskBoard.timeline);
});
test('M3b 兩任務綁定隔離項目異常與 committed 時間線', t => {
  const a = scenario(5), b = scenario(4); t.after(a.cleanup); t.after(b.cleanup);
  a.cli('task-bind', b.root);
  const payload = JSON.parse(a.cli('focus')).taskBoard;
  assert.equal(payload.key, b.payload.taskBoard.key);
  assert.deepEqual(payload.timeline, b.payload.taskBoard.timeline);
  assert.doesNotMatch(a.cli('task-todos', '--timeline'), /明確重開/);
  b.cli('task-bind', a.root);
  assert.equal(JSON.parse(b.cli('focus')).taskBoard.key, a.payload.taskBoard.key);
  assert.deepEqual(JSON.parse(b.cli('focus')).taskBoard.problems, []);
});
test('M3b 正本忽略多段舊待辦與非標準報告檔名，全部報告由 ID 保留', t => {
  const s = scenario(3); t.after(s.cleanup);
  fs.writeFileSync(path.join(s.root, 'board.md'), '## 待辦\n1. 不可復活\n## 待辦\n1. 舊項目');
  fs.mkdirSync(path.join(s.root, 'lines/old'), { recursive: true });
  fs.writeFileSync(path.join(s.root, 'lines/old/r14-fork-report-2.md'), 'Status: done');
  const model = taskBoardModel({ folder: readTaskFolder(s.root) });
  assert.equal(model.unacked, 0);
  assert.equal(model.sections[0].label, '已完成');
  assert.doesNotMatch(s.cli('board'), /不可復活|舊項目/);
  assert.equal(readTaskFolder(s.root).view.reports.at(-1).historical, true);
});

test('M3b 同宿主兩 pane 的 task-todos 與 task read 不被全域綁定污染', t => {
  const a = scenario(5), b = scenario(4); t.after(a.cleanup); t.after(b.cleanup);
  const registry = path.join(a.home, 'registry');
  const host = path.join(a.home, 'host'); fs.mkdirSync(host);
  fs.writeFileSync(path.join(host, 'state.json'), JSON.stringify({
    workspaces: [{ workspace_id: 'w', label: '驗證宿主' }],
    panes: ['w:1', 'w:2'].map((pane, index) => ({ pane_id: pane, workspace_id: 'w', tab_id: `w:t${index}`, cwd: index ? b.root : a.root, foreground_cwd: index ? b.root : a.root })),
    agents: [],
  }));
  fs.writeFileSync(path.join(a.env.WORKTREE_CONSOLE_HOME, 'consoles.json'), JSON.stringify(['w:1', 'w:2']));
  fs.writeFileSync(path.join(a.env.WORKTREE_CONSOLE_HOME, 'focus.json'), JSON.stringify({ consoleSessions: ['a-session', 'b-session'] }));
  const shared = { ...a.env, HERDR_ENV: '1', HERDR_BIN: path.resolve('test/fixtures/worktree-console/fake-herdr.mjs'), FAKE_HERDR_DIR: host, HERDR_SOCKET_PATH: '/tmp/m3b.sock', HERDR_SESSION: 'test', HERDR_WORKSPACE_ID: 'w', COMMANDER_REGISTRY_DIR: registry, COMMANDER_RECEIPTS_DIR: path.join(a.home, 'receipts') };
  const invoke = (pane, session, ...args) => {
    const result = spawnSync(process.execPath, ['skills/worktree-console/scripts/console.mjs', ...args], { env: { ...shared, HERDR_PANE_ID: pane, CLAUDE_CODE_SESSION_ID: session }, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    return result.stdout.trim();
  };
  invoke('w:1', 'a-session', 'task-bind', a.root);
  invoke('w:2', 'b-session', 'task-bind', b.root);
  assert.equal(JSON.parse(invoke('w:1', 'a-session', 'task', 'read')).state.taskId, a.state.taskId);
  assert.equal(JSON.parse(invoke('w:2', 'b-session', 'task', 'read')).state.taskId, b.state.taskId);
  assert.match(invoke('w:1', 'a-session', 'task-todos', '--timeline'), /item reopen/);
  assert.doesNotMatch(invoke('w:2', 'b-session', 'task-todos', '--timeline'), /item reopen/);
  const focusA = JSON.parse(invoke('w:1', 'a-session', 'focus')).taskBoard;
  const focusB = JSON.parse(invoke('w:2', 'b-session', 'focus')).taskBoard;
  assert.equal(focusA.key, fs.realpathSync(a.root));
  assert.equal(focusB.key, fs.realpathSync(b.root));
  assert.equal(focusA.taskId, a.state.taskId);
  assert.equal(focusB.taskId, b.state.taskId);
  assert.deepEqual(focusA.timeline, a.payload.taskBoard.timeline);
  assert.deepEqual(focusB.timeline, b.payload.taskBoard.timeline);
  assert.deepEqual(focusB.problems, []);
});

test('M3b 已完成 item 與仍工作中的 session 分列，進度不被 busy 降低', t => {
  const s = scenario(0); t.after(s.cleanup);
  const state = s.state;
  state.lines = [{ id: 'line', label: '執行線', worktree: s.root, ownerRole: 'worker' }];
  state.items[1].lineId = 'line';
  fs.writeFileSync(path.join(s.root, 'task-state.json'), JSON.stringify(state));
  const model = taskBoardModel({ folder: readTaskFolder(s.root), sessions: [{ handle: 'worker-pane', paneKey: 'worker-pane', cwd: s.root, status: { kind: 'busy' }, agent: { sessionId: 'worker-session' } }] });
  assert.equal(model.sections.find(section => section.key === 'done').cards[0].name, '父項 1/1');
  const session = model.sections.find(section => section.key === 'busy').cards[0];
  assert.equal(session.lineState, 'done');
  assert.equal(session.sessionState, 'busy');
});

test('M3b unknown run 的身分與下一步優先於 doing 待辦，宿主只通知一次', async t => {
  const s = await unknownScenario(); t.after(s.cleanup);
  const output = s.cli('task-todos');
  assert.match(output, /unknown-run.*執行狀態未確認/);
  assert.match(output, /核對原執行身分/);
  const board = s.cli('board').split('\n');
  assert.match(board[3], /unknown-run/);
  assert.match(board[4], /下一步：核對原執行身分/);
});

test('M3b 正本 session 依本任務 receipt 歸線，指揮身分仍核對存活 session', t => {
  const s = scenario(0); t.after(s.cleanup);
  s.state.lines = ['left', 'right'].map(id => ({ id, label: id === 'left' ? '左線' : '右線', worktree: s.root, ownerRole: 'worker' }));
  s.state.items[1].lineId = 'right';
  fs.writeFileSync(path.join(s.root, 'task-state.json'), JSON.stringify(s.state));
  const folder = readTaskFolder(s.root);
  folder.receipts = [
    { task: path.join(s.home, '另一任務'), worktree: s.root, doc: path.join(s.root, 'lines/left/report.md') },
    { task: s.root, worktree: s.root, doc: path.join(s.root, 'lines/right/report.md') },
  ];
  const sessions = ['self', 'worker'].map(handle => ({ handle, paneKey: handle, cwd: s.root, status: { kind: 'busy' }, agent: { sessionId: `${handle}-session` } }));
  const inputs = { folder, sessions, self: { handle: 'self' }, scope: { identity: { selfHandle: 'commander', sessionId: 'current-session' } }, terminals: [{ handle: 'commander', agentAlive: true, sessionId: 'current-session' }] };
  const model = taskBoardModel(inputs);
  assert.equal(model.current, 'right');
  assert.equal(model.sections.find(section => section.key === 'busy').cards[0].line, 'right');
  assert.equal(model.sections.find(section => section.key === 'busy').cards[0].lineState, 'done');
  assert.deepEqual(model.commander, { label: null, sessionId: 'current-session', offline: false });
  const stale = taskBoardModel({ ...inputs, terminals: [{ handle: 'commander', agentAlive: true, sessionId: 'old-session' }] });
  assert.equal(stale.commander.sessionId, null);
  assert.equal(stale.commander.offline, true);
});

test('M3b 複製正本的相同 taskId 仍以實體任務路徑隔離 scope', t => {
  const s = scenario(0); t.after(s.cleanup);
  const copy = path.join(s.home, '另一資料夾');
  fs.mkdirSync(copy);
  fs.writeFileSync(path.join(copy, 'task-state.json'), JSON.stringify(s.state));
  const original = taskBoardModel({ folder: readTaskFolder(s.root) });
  const other = taskBoardModel({ folder: readTaskFolder(copy) });
  assert.equal(original.taskId, other.taskId);
  assert.equal(original.key, fs.realpathSync(s.root));
  assert.equal(other.key, fs.realpathSync(copy));
  assert.notEqual(original.key, other.key);
});
