import "./fixtures/isolate-env.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { makeTask, cli, cardFlags } from "./fixtures/task-cli.mjs";
import { archiveTask, archivePlan, ARCHIVE_FORMAT } from "../skills/worktree-console/scripts/task-archive.mjs";
import { atomicWrite, readTask } from "../skills/worktree-console/scripts/task-store.mjs";
import { validateTaskState } from "../skills/worktree-console/scripts/task-schema.mjs";
import { taskBoardModel } from "../skills/worktree-console/scripts/task-view.mjs";
import { forkTaskStateView } from "../skills/worktree-console/scripts/task-generated.mjs";
import { renderDigest, renderSweep } from "../skills/worktree-console/scripts/task-digest.mjs";
import { staleItems } from "../skills/worktree-console/scripts/task-staleness.mjs";
import { runLiveness } from "../skills/worktree-console/scripts/task-runs.mjs";
import { TASK_HELP } from "../skills/worktree-console/scripts/task-help.mjs";

// The CLI reads the real clock, so the fixture is laid out backwards from now.
const NOW = Date.now();
const LIMITS = { recentEvents: 5, recentHours: 24, timelineEvents: 4, closedQuestionHours: 24 };
const at = (ms) => new Date(ms).toISOString();
const ok = (result) => assert.equal(result.status, 0, result.stdout + result.stderr);

/**
 * A task with real commands (groups, reports, an accept, an ack, a run, questions), then hundreds of filler events, all moved
 * into the past: the last two events land inside the 24-hour window, the rest one per hour back from two days ago.
 * Built once; each test works on its own copy.
 */
function buildTemplate() {
  const task = makeTask({ after: (cleanup) => process.on("exit", cleanup) });
  ok(cli(task, ["item", "add", "--id", "g", "--title", "第一輪", "--group"]));
  for (const id of ["c1", "c2", "c3"]) ok(cli(task, ["item", "add", "--id", id, "--parent", "g", "--title", `工作 ${id}`, "--criterion", "成果可驗收", "--next", "開始"]));
  for (const id of ["c1", "c2"]) {
    fs.writeFileSync(path.join(task.root, `${id}.md`), "報告\n");
    ok(cli(task, ["report", "submit", "--item", id, "--evidence", `${id}.md`, "--reviewer", "owner"]));
  }
  const [r1, r2] = task.state().reports;
  ok(cli(task, ["report", "accept", "--id", r1.id, "--by", "owner"]));
  ok(cli(task, ["report", "ack", "--id", r2.id]));
  ok(cli(task, ["run", "start", "--item", "c3", "--id", "run-1", "--executor", "codex:w1", "--mode", "independent", "--next", "等結果"]));
  for (const id of ["q-old", "q-ref", "q-new", "q-open"]) ok(cli(task, ["question", "ask", "--id", id, "--text", `問題 ${id}`, "--option", "好", "--option", "不好", ...cardFlags(2)]));
  for (const id of ["q-old", "q-ref", "q-new"]) ok(cli(task, ["question", "answer", "--id", id, "--answer", "好"]));
  ok(cli(task, ["decision", "record", "--text", "照 q-ref 的回答做", "--source", "question:q-ref", "--no-work", "只測引用"]));

  const state = task.state();
  const items = state.items.map((item) => item.id);
  const filler = Array.from({ length: 300 }, (_, i) => ({
    ...structuredClone(state.events.at(-1)), id: `filler-${i}`, commandId: `filler-${i}`, command: i % 3 ? "item update" : "run start",
    actor: i % 7 ? { host: "local", id: "task-cli" } : { host: "codex", id: "w1" }, result: { id: i % 3 ? items[i % items.length] : "run-1" },
  }));
  const answerOf = (id) => state.events.findIndex((event) => event.command === "question answer" && event.result?.id === id);
  // The answer to q-new is pushed to the end, so it is the one closed less than a day ago.
  const late = state.events.splice(answerOf("q-new"), 1);
  const events = [...state.events.slice(0, 3), ...filler, ...state.events.slice(3), ...late];
  const start = NOW - 2 * 86_400_000 - events.length * 3_600_000;
  events.forEach((event, i) => {
    const time = i >= events.length - 2 ? NOW - 3_600_000 + i : start + i * 3_600_000;
    Object.assign(event, { occurredAt: at(time), recordedAt: at(time) });
  });
  state.events = events;
  state.createdAt = at(start - 3_600_000);
  state.updatedAt = at(NOW - 1000);
  // An unknown run is judged by its executor's events since observedAt, which lie well outside the newest few.
  Object.assign(state.runs.find((run) => run.id === "run-1"), { status: "unknown", nextAction: "看外派分頁還在不在", observedAt: at(start + 50 * 3_600_000) });
  assert.equal(validateTaskState(state).ok, true, JSON.stringify(validateTaskState(state).errors?.slice(0, 3)));
  atomicWrite(path.join(task.root, "task-state.json"), JSON.stringify(state, null, 2) + "\n");
  return task;
}
let template;
function bigTask(t) {
  template ??= buildTemplate();
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "wtc-archive-")));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const root = path.join(home, "task");
  fs.cpSync(template.root, root, { recursive: true });
  return { root, env: template.env, state: () => readTask(root, validateTaskState) };
}

/** Everything a reader sees, minus what an archive is meant to change: the revision and how far back the timeline reaches. */
function rendered(root, state) {
  const view = forkTaskStateView(state);
  const model = taskBoardModel({ folder: { dir: root, name: state.title, lines: [], view, state, problems: [] }, sessions: [], self: { handle: "console" }, now: NOW });
  return {
    model: { ...model, revision: 0, timelineRows: model.timelineRows.slice(-LIMITS.timelineEvents) },
    digest: renderDigest(state, { now: NOW, dir: root }).replace(/ · rev \d+/, ""),
    sweep: renderSweep(state, { now: NOW, dir: root }),
    todos: { ...view, revision: 0, timeline: undefined },
    stale: staleItems(state, NOW),
    runs: state.runs.map((run) => runLiveness(run, state)),
  };
}

test("archive moves closed questions and old events while board, todos, digest, sweep and run liveness read the same", (t) => {
  const task = bigTask(t);
  const before = task.state();
  const preview = archiveTask(task.root, { now: NOW, limits: LIMITS });
  assert.match(preview.preview, /^預覽（沒有寫入）/);
  assert.match(preview.preview, new RegExp(`history/archive-\\d{8}-r${before.revision}\\.json`));
  assert.deepEqual(task.state(), before, "the dry run writes nothing");
  assert.equal(fs.existsSync(path.join(task.root, "history")), false);

  const result = archiveTask(task.root, { yes: true, now: NOW, limits: LIMITS });
  assert.equal(result.ok, true);
  const after = task.state();
  assert.equal(after.revision, before.revision + 1);
  assert.deepEqual(after.questions.map((q) => q.id).sort(), ["q-new", "q-open", "q-ref"], "open, referenced and recently closed questions stay");
  assert.ok(after.events.length < before.events.length / 4, `${after.events.length} of ${before.events.length} events kept`);
  assert.deepEqual(after.events.at(-1).result, { archived: { questions: 1, events: before.events.length - after.events.length + 1 }, files: result.files });
  const shown = rendered(task.root, before);
  assert.equal(shown.model.timelineRows.length, LIMITS.timelineEvents);
  assert.equal(shown.runs.find((run) => run.state === "running")?.word, "外派中", "the unknown run is alive only through an executor event the archive must keep");
  assert.ok(shown.stale.length && shown.model.todos.length);
  assert.deepEqual(rendered(task.root, after), shown);

  const [file] = result.files;
  const archive = JSON.parse(fs.readFileSync(path.join(task.root, file), "utf8"));
  assert.equal(archive.format, ARCHIVE_FORMAT);
  assert.deepEqual(archive.questions.map((q) => q.id), ["q-old"]);
  const kept = new Set(after.events.map((event) => event.id));
  assert.deepEqual([...archive.events, ...after.events.slice(0, -1)].map((e) => e.id).sort(), before.events.map((e) => e.id).sort(), "every event is in exactly one place");
  assert.ok(archive.events.every((event) => !kept.has(event.id)));
});

test("a commit that fails leaves its archive file; the rerun writes no second copy and still trims the state", (t) => {
  const task = bigTask(t);
  const before = task.state();
  assert.throws(() => archiveTask(task.root, { yes: true, now: NOW, limits: LIMITS, fault: (stage, file) => { if (stage === "beforeRename" && file.endsWith("task-state.json")) throw new Error("寫入中斷"); } }), /寫入中斷/);
  assert.deepEqual(task.state(), before);
  const history = path.join(task.root, "history");
  assert.equal(fs.readdirSync(history).length, 1);

  const result = archiveTask(task.root, { yes: true, now: NOW, limits: LIMITS });
  assert.deepEqual(fs.readdirSync(history), [path.basename(result.files[0])], "the rerun reuses the first file");
  assert.deepEqual(archivePlan(task.state(), { now: NOW, limits: LIMITS }).questions, []);
  archiveTask(task.root, { yes: true, now: NOW, limits: LIMITS });
  const archived = fs.readdirSync(history).flatMap((name) => JSON.parse(fs.readFileSync(path.join(history, name), "utf8")).events.map((event) => event.id));
  assert.equal(new Set(archived).size, archived.length, "no event is archived twice");
  assert.ok(task.state().events.every((event) => !archived.includes(event.id)));
});

test("an archive file of the same name is never replaced", (t) => {
  const task = bigTask(t);
  const name = archiveTask(task.root, { now: NOW, limits: LIMITS }).preview.match(/history\/(archive-[\w-]+)\.json/)[1];
  const history = path.join(task.root, "history");
  fs.mkdirSync(history);
  const taken = path.join(history, `${name}.json`);
  fs.writeFileSync(taken, "{\"mine\":true}\n");
  const result = archiveTask(task.root, { yes: true, now: NOW, limits: LIMITS });
  assert.deepEqual(result.files, [`history/${name}-2.json`]);
  assert.equal(fs.readFileSync(taken, "utf8"), "{\"mine\":true}\n");
});

test("CLI: the dry run is the default, --yes writes, and answering an archived question names its file", (t) => {
  const task = bigTask(t);
  const before = task.state();
  const dry = cli(task, ["archive"]);
  ok(dry);
  assert.match(dry.stdout, /會搬走：已結案題目 1 題/);
  assert.deepEqual(task.state(), before);
  const yes = cli(task, ["archive", "--yes"]);
  ok(yes);
  assert.equal(yes.json.archived.questions, 1);
  const answer = cli(task, ["question", "answer", "--id", "q-old", "--answer", "好"]);
  assert.equal(answer.status, 1);
  assert.equal(answer.json.code, "QUESTION_ARCHIVED");
  assert.match(answer.json.message, new RegExp(`封存到 ${yes.json.files[0].replace(/[.]/g, "\\.")}`));
  assert.equal(cli(task, ["question", "answer", "--id", "missing", "--answer", "好"]).json.code, "NOT_FOUND");
  assert.equal(readTask(task.root, validateTaskState).questions.some((q) => q.id === "q-old"), false);
  assert.match(TASK_HELP, /archive \[--yes\]/);
});
