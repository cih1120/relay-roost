import "./fixtures/isolate-env.mjs";
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { scenario, settle, cases, unknownScenario, doneStarsScenario } from './fixtures/task-m3b-scenarios.mjs';
import { spawnSync } from 'node:child_process';
import { readTaskFolder } from '../skills/worktree-console/scripts/task-board.mjs';
import { taskBoardModel } from '../skills/worktree-console/scripts/task-view.mjs';
import { readTask } from '../skills/worktree-console/scripts/task-store.mjs';
const itemCards = board => board.sections.flatMap(section => section.cards.filter(card => card.key.includes(':item:')).map(card => ({ ...card, section: section.key })));
const leafOf = board => itemCards(board).find(card => card.key.endsWith(':item:leaf'));
// Each case checks its notice semantics in the task's own text and state first, then across the Focus
// polls before → after → again, and only then the shared same-revision contract.
const caseChecks = [
  s => {
    assert.deepEqual(s.notifications, []);
    assert.doesNotMatch(s.todos, /待驗收|執行中斷|外派查不到/);
    assert.equal(leafOf(s.before.taskBoard).section, 'review');
    for (const board of [s.after.taskBoard, s.again.taskBoard]) {
      assert.deepEqual(itemCards(board).map(card => card.section), ['done', 'done']);
      assert.deepEqual(board.problems, []);
    }
    assert.equal(leafOf(s.again.taskBoard).attemptId, leafOf(s.before.taskBoard).attemptId);
  },
  s => {
    assert.equal(s.state.items[1].status, 'review');
    assert.match(s.todos, /待驗收/);
    assert.doesNotMatch(s.todos, /✶/);
    assert.doesNotMatch(s.board, /✶ \d+ 份回報|已完成/);
    assert.equal(leafOf(s.before.taskBoard).star, 1);
    for (const board of [s.after.taskBoard, s.again.taskBoard]) {
      assert.equal(leafOf(board).section, 'review');
      assert.equal(leafOf(board).star, 0);
      assert.equal(board.unacked, 0);
    }
  },
  s => {
    assert.deepEqual(s.state.items.map(item => item.status), ['done', 'done']);
    assert.equal(s.state.events.filter(event => event.command === 'report accept').length, 1);
    assert.doesNotMatch(s.todos, /待驗收|✶/);
    // The child under review lifts its parent into the same section instead of leaving the parent behind in 待辦.
    assert.deepEqual(itemCards(s.before.taskBoard).map(card => [card.rails, card.name, card.section]), [['', '父項', 'review'], ['╰─ ', '子項', 'review']]);
    for (const board of [s.after.taskBoard, s.again.taskBoard]) assert.deepEqual(itemCards(board).map(card => [card.rails, card.name, card.progress && `${card.progress.done}/${card.progress.total}`, card.section]), [['', '父項', '1/1', 'done'], ['╰─ ', '子項', null, 'done']]);
  },
  s => {
    assert.equal(s.state.reports.at(-1).history, true);
    assert.deepEqual(s.state.items.map(item => item.status), ['done', 'done']);
    assert.doesNotMatch(s.todos, /✶|待驗收/);
    for (const board of [s.before.taskBoard, s.after.taskBoard, s.again.taskBoard]) {
      assert.deepEqual(itemCards(board).map(card => [card.section, card.star]), [['done', 0], ['done', 0]]);
      assert.equal(board.unacked, 0);
    }
    assert.equal(leafOf(s.after.taskBoard).attemptId, leafOf(s.before.taskBoard).attemptId);
  },
  s => {
    assert.equal(s.state.runs[0].pendingNotice, undefined);
    assert.deepEqual(s.notifications, []);
    assert.doesNotMatch(s.todos, /核對日誌並重開|待驗收/);
    assert.match(s.before.taskBoard.problems.join('\n'), /執行中斷/);
    for (const board of [s.after.taskBoard, s.again.taskBoard]) {
      assert.deepEqual(board.problems, []);
      assert.deepEqual(itemCards(board).map(card => card.section), ['done', 'done']);
    }
  },
  s => {
    assert.equal(s.state.events.filter(event => event.command === 'item reopen').length, 1);
    assert.equal(s.state.items[1].status, 'queued');
    assert.doesNotMatch(s.todos, /✶/);
    assert.equal(leafOf(s.before.taskBoard).section, 'done');
    assert.notEqual(leafOf(s.after.taskBoard).attemptId, leafOf(s.before.taskBoard).attemptId);
    assert.equal(leafOf(s.again.taskBoard).attemptId, leafOf(s.after.taskBoard).attemptId);
    assert.equal(leafOf(s.after.taskBoard).section, 'idle');
  },
];
for (const [index, name] of cases.entries()) test(`M3b CLI ${name}`, async t => {
  const s = await settle(scenario(index)); t.after(s.cleanup);
  s.todos = s.cli('task-todos', '--timeline');
  s.board = s.board();
  caseChecks[index](s);
  const graph = JSON.parse(s.cli('task-todos', '--json'));
  const read = JSON.parse(s.cli('task', 'read'));
  for (const revision of [s.after.taskBoard.revision, s.again.taskBoard.revision, graph.revision]) assert.equal(revision, read.revision);
  assert.match(s.todos, new RegExp(`revision ${read.revision}`));
  assert.match(s.board, new RegExp(`revision ${read.revision}`));
  assert.equal(graph.taskId, s.after.taskBoard.taskId);
  assert.equal(s.after.taskBoard.key, fs.realpathSync(s.root));
  assert.deepEqual(s.again.taskBoard.timelineRows, s.after.taskBoard.timelineRows);
});
test('M3b 兩任務綁定隔離項目異常與 committed 時間線', t => {
  const a = scenario(5), b = scenario(4); t.after(a.cleanup); t.after(b.cleanup);
  a.cli('task-bind', b.root);
  const payload = JSON.parse(a.cli('focus')).taskBoard;
  assert.equal(payload.key, b.after.taskBoard.key);
  assert.deepEqual(payload.timelineRows, b.after.taskBoard.timelineRows);
  assert.doesNotMatch(a.cli('task-todos', '--timeline'), /明確重開/);
  b.cli('task-bind', a.root);
  assert.equal(JSON.parse(b.cli('focus')).taskBoard.key, a.after.taskBoard.key);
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
  assert.doesNotMatch(s.board(), /不可復活|舊項目/);
  assert.equal(readTaskFolder(s.root).view.reports.at(-1).historical, true);
});

test('M3b 同宿主兩 pane 的 task-todos 與 task read 不被全域綁定污染', t => {
  const a = scenario(5), b = scenario(4); t.after(a.cleanup); t.after(b.cleanup);
  const registry = path.join(a.home, 'registry');
  const host = path.join(a.home, 'two-pane-host'); fs.mkdirSync(host);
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
  assert.equal(JSON.parse(invoke('w:1', 'a-session', 'task', 'read')).state.taskId, a.after.taskBoard.taskId);
  assert.equal(JSON.parse(invoke('w:2', 'b-session', 'task', 'read')).state.taskId, b.after.taskBoard.taskId);
  assert.match(invoke('w:1', 'a-session', 'task-todos', '--timeline'), /item reopen/);
  assert.doesNotMatch(invoke('w:2', 'b-session', 'task-todos', '--timeline'), /item reopen/);
  const focusA = JSON.parse(invoke('w:1', 'a-session', 'focus')).taskBoard;
  const focusB = JSON.parse(invoke('w:2', 'b-session', 'focus')).taskBoard;
  assert.equal(focusA.key, fs.realpathSync(a.root));
  assert.equal(focusB.key, fs.realpathSync(b.root));
  assert.equal(focusA.taskId, a.after.taskBoard.taskId);
  assert.equal(focusB.taskId, b.after.taskBoard.taskId);
  assert.deepEqual(focusA.timelineRows, a.after.taskBoard.timelineRows);
  assert.deepEqual(focusB.timelineRows, b.after.taskBoard.timelineRows);
  assert.deepEqual(focusB.problems, []);
});

test('M3b 已完成 item 與仍工作中的 session 分列，進度不被 busy 降低', t => {
  const s = scenario(0); t.after(s.cleanup);
  const state = readTask(s.root);
  state.lines = [{ id: 'line', label: '執行線', worktree: s.root, ownerRole: 'worker' }];
  state.items[1].lineId = 'line';
  fs.writeFileSync(path.join(s.root, 'task-state.json'), JSON.stringify(state));
  const model = taskBoardModel({ folder: readTaskFolder(s.root), sessions: [{ handle: 'worker-pane', paneKey: 'worker-pane', cwd: s.root, status: { kind: 'busy' }, agent: { sessionId: 'worker-session' } }] });
  assert.deepEqual(model.sections.find(section => section.key === 'done').cards[0].progress, { done: 1, total: 1, review: 0 });
  const session = model.sections.find(section => section.key === 'busy').cards[0];
  assert.equal(session.lineState, 'done');
  assert.equal(session.sessionState, 'busy');
});

test('M3b unknown run 的身分與下一步優先於 doing 待辦，宿主只通知一次', async t => {
  const s = await unknownScenario(); t.after(s.cleanup);
  const output = s.cli('task-todos');
  assert.match(output, /unknown-run.*外派查不到/);
  assert.match(output, /看外派分頁還在不在/);
  const board = s.board().split('\n');
  assert.match(board[3], /unknown-run/);
  assert.match(board[4], /下一步：看外派分頁還在不在/);
  assert.equal(s.graph.revision, s.payload.taskBoard.revision);
  assert.equal(s.graph.runAlerts[0].id, 'unknown-run');
  assert.equal(s.state.items[1].status, 'doing');
});

test('M3b 正本 session 依本任務 receipt 歸線，指揮身分仍核對存活 session', t => {
  const s = scenario(0); t.after(s.cleanup);
  const state = readTask(s.root);
  state.lines = ['left', 'right'].map(id => ({ id, label: id === 'left' ? '左線' : '右線', worktree: s.root, ownerRole: 'worker' }));
  state.items[1].lineId = 'right';
  fs.writeFileSync(path.join(s.root, 'task-state.json'), JSON.stringify(state));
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
  fs.writeFileSync(path.join(copy, 'task-state.json'), fs.readFileSync(path.join(s.root, 'task-state.json')));
  const original = taskBoardModel({ folder: readTaskFolder(s.root) });
  const other = taskBoardModel({ folder: readTaskFolder(copy) });
  assert.equal(original.taskId, other.taskId);
  assert.equal(original.key, fs.realpathSync(s.root));
  assert.equal(other.key, fs.realpathSync(copy));
  assert.notEqual(original.key, other.key);
});

const runIn = (s, pane, ...args) => spawnSync(process.execPath, ['skills/worktree-console/scripts/console.mjs', ...args], { env: { ...s.env, HERDR_PANE_ID: pane, CLAUDE_CODE_SESSION_ID: `${pane}-session` }, encoding: 'utf8' });

const outsideHerdr = (s, ...args) => { const { HERDR_PANE_ID, ...env } = s.env; return spawnSync(process.execPath, ['skills/worktree-console/scripts/console.mjs', ...args], { env, encoding: 'utf8' }); };

test('Herdr 未綁定的 pane 拒絕 task 與 task-todos，不讀寫全域選取的任務', t => {
  const s = scenario(5); t.after(s.cleanup);
  assert.equal(outsideHerdr(s, 'task-bind', s.root).status, 0);
  const before = fs.readFileSync(path.join(s.root, 'task-state.json'), 'utf8');
  for (const args of [['task', 'read'], ['task', 'item', 'add', '--title', '誤寫項目', '--criterion', '不應出現'], ['task-todos']]) {
    const result = runIn(s, 'w:other', ...args);
    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, /本 pane 尚未綁定任務/);
    assert.doesNotMatch(result.stdout, /完成驗收任務|子項/);
  }
  assert.equal(fs.readFileSync(path.join(s.root, 'task-state.json'), 'utf8'), before);
});

test('Herdr 綁定 Markdown 任務的 pane 讀舊待辦，typed commands 明確拒絕，不碰全域正本', t => {
  const s = scenario(5); t.after(s.cleanup);
  const legacy = path.join(s.home, '舊任務');
  fs.mkdirSync(legacy);
  fs.writeFileSync(path.join(legacy, 'board.md'), '## 待辦\n\n1. 舊待辦項目\n');
  const bound = runIn(s, 'w:legacy', 'task-bind', legacy);
  assert.equal(bound.status, 0, bound.stdout + bound.stderr);
  // Select the canonical task globally so any fallback to the global selection would show.
  assert.equal(outsideHerdr(s, 'task-bind', s.root).status, 0);
  const before = fs.readFileSync(path.join(s.root, 'task-state.json'), 'utf8');
  const todos = runIn(s, 'w:legacy', 'task-todos');
  assert.equal(todos.status, 0, todos.stdout + todos.stderr);
  assert.match(todos.stdout, /舊待辦項目/);
  assert.doesNotMatch(todos.stdout, /父項|子項/);
  const typed = runIn(s, 'w:legacy', 'task', 'item', 'add', '--title', '誤寫項目', '--criterion', '不應出現');
  assert.equal(typed.status, 1, typed.stdout);
  assert.match(typed.stderr, /舊 Markdown 任務/);
  assert.equal(fs.readFileSync(path.join(s.root, 'task-state.json'), 'utf8'), before);
});

test('Herdr pane 綁定 A 後 task-new B，之後新增項目只落在 B', t => {
  const s = scenario(5); t.after(s.cleanup);
  const a = readTask(s.root);
  const created = runIn(s, 'w:console', 'task-new', '新任務 B');
  assert.equal(created.status, 0, created.stdout + created.stderr);
  const b = JSON.parse(created.stdout).task;
  assert.equal(runIn(s, 'w:console', 'task', 'item', 'add', '--id', 'b-group', '--group', '--title', 'B 的大項').status, 0);
  const added = runIn(s, 'w:console', 'task', 'item', 'add', '--id', 'b-item', '--parent', 'b-group', '--title', 'B 的項目', '--criterion', '驗收');
  assert.equal(added.status, 0, added.stdout + added.stderr);
  assert.deepEqual(readTask(b).items.map(item => item.id), ['b-group', 'b-item']);
  assert.deepEqual(readTask(s.root).items, a.items);
  assert.equal(readTask(s.root).revision, a.revision);
});

test('兩個無工作線的完成項驗收通過即已核對，board 與 Focus 完成分區均無未核對星號', t => {
  const s = doneStarsScenario(); t.after(s.cleanup);
  assert.match(s.board(), /✓ 已完成 3(?:\n|$)/);
  assert.doesNotMatch(s.board(), /✶ \d+ 份回報未核對/);
  const done = s.payload.taskBoard.sections.find(section => section.key === 'done');
  assert.deepEqual(done.cards.map(card => [card.line, card.star]), [[null, 0], [null, 0], [null, 0]]);
  assert.equal(done.stars, 0);
  assert.equal(s.payload.taskBoard.unacked, 0);
});

test('task read 生成內容未變時不重寫 board／pending-owner／decisions／事件鏡像，遺失或損壞時補寫', async t => {
  const s = await settle(scenario(4)); t.after(s.cleanup);
  const files = ['board.md', 'pending-owner.md', 'decisions.md', '.console/events.json'].map(file => path.join(s.root, file));
  const snapshot = () => files.map(file => { const stat = fs.statSync(file); return { file, ino: stat.ino, mtimeMs: stat.mtimeMs, text: fs.readFileSync(file, 'utf8') }; });
  const first = snapshot();
  s.cli('task', 'read'); s.cli('task-todos'); s.focus(); s.board();
  assert.deepEqual(snapshot(), first);
  assert.equal(fs.existsSync(path.join(s.root, '.console/live-state.json')), false);
  assert.match(first[0].text, new RegExp(`generatedAt=${readTask(s.root).updatedAt} `));
  fs.rmSync(files[0]);
  fs.writeFileSync(files[2], '<!-- GENERATED / 損壞 -->');
  s.cli('task', 'read');
  assert.deepEqual(snapshot().map(entry => entry.text), first.map(entry => entry.text));
});

test('Herdr 每種 task-bind 寫法都只綁定本 pane：-- 與 --json 換到 B 後項目只落 B，不支援的選項拒絕', t => {
  const s = scenario(5); t.after(s.cleanup);
  const a = readTask(s.root);
  const created = outsideHerdr(s, 'task-new', '任務 B');
  assert.equal(created.status, 0, created.stdout + created.stderr);
  const b = JSON.parse(created.stdout).task;
  for (const [index, spelling] of [['--', b], [b, '--json']].entries()) {
    assert.equal(runIn(s, 'w:console', 'task-bind', s.root).status, 0);
    const bound = runIn(s, 'w:console', 'task-bind', ...spelling);
    assert.equal(bound.status, 0, bound.stdout + bound.stderr);
    assert.equal(JSON.parse(bound.stdout).task, fs.realpathSync(b));
    assert.equal(runIn(s, 'w:console', 'task', 'item', 'add', '--id', `g-${index}`, '--group', '--title', `B 的大項 ${index}`).status, 0);
    const added = runIn(s, 'w:console', 'task', 'item', 'add', '--id', `b-${index}`, '--parent', `g-${index}`, '--title', 'B 的項目', '--criterion', '驗收');
    assert.equal(added.status, 0, added.stdout + added.stderr);
  }
  assert.deepEqual(readTask(b).items.map(item => item.id), ['g-0', 'b-0', 'g-1', 'b-1']);
  assert.deepEqual(readTask(s.root).items, a.items);
  const rejected = runIn(s, 'w:console', 'task-bind', s.root, '--dir', s.root);
  assert.equal(rejected.status, 1, rejected.stdout);
  assert.match(rejected.stderr, /用法：console.mjs task-bind/);
  assert.equal(JSON.parse(runIn(s, 'w:console', 'task', 'read').stdout).state.taskId, readTask(b).taskId);
});

test('Herdr 建立或綁定任務不改全域選取：非 Herdr 選 A 後，pane 建立 B、綁定正本與 Markdown 任務，外部 CLI 仍指向 A', t => {
  const s = scenario(5); t.after(s.cleanup);
  assert.equal(outsideHerdr(s, 'task-bind', s.root).status, 0);
  const modeBefore = JSON.parse(outsideHerdr(s, 'task-mode', 'read').stdout);
  const created = runIn(s, 'w:console', 'task-new', '任務 B');
  assert.equal(created.status, 0, created.stdout + created.stderr);
  const b = JSON.parse(created.stdout).task;
  assert.deepEqual(JSON.parse(outsideHerdr(s, 'task-mode', 'read').stdout), modeBefore);
  const legacy = path.join(s.home, '舊任務');
  fs.mkdirSync(legacy);
  fs.writeFileSync(path.join(legacy, 'board.md'), '## 待辦\n\n1. 舊待辦項目\n');
  for (const folder of [b, legacy]) assert.equal(runIn(s, 'w:console', 'task-bind', folder).status, 0);
  assert.deepEqual(JSON.parse(outsideHerdr(s, 'task-mode', 'read').stdout), modeBefore);
  const read = outsideHerdr(s, 'task', 'read');
  assert.equal(read.status, 0, read.stdout + read.stderr);
  assert.equal(JSON.parse(read.stdout).state.taskId, readTask(s.root).taskId);
});

test('已綁任務目錄暫時讀不到，不回報成解除綁定，恢復後可重新讀取', t => {
  const s = scenario(0); t.after(s.cleanup);
  const offline = path.join(s.home, 'offline');
  fs.renameSync(s.root, offline);
  const payload = JSON.parse(s.cli('focus'));
  assert.equal(payload.taskReadFailed, s.after.taskBoard.key);
  fs.renameSync(offline, s.root);
  assert.equal(s.focus().taskId, s.after.taskBoard.taskId);
});
