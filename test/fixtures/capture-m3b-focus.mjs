import fs from 'node:fs';
import "./isolate-env.mjs";
import { cases, scenario, settle, unknownScenario, doneStarsScenario } from './task-m3b-scenarios.mjs';

// The plugin test sandbox cannot import Node builtins or run processes, so this script
// drives the current CLI right before `claude plugin test .` and hands the renderer
// tests this run's payloads as a pure-data module. The output is never committed.
function capture(s, pick) {
  try { return pick(s); } finally { s.cleanup(); }
}
const scenarios = [];
for (const index of cases.keys()) scenarios.push(capture(await settle(scenario(index)), s => ({ before: s.before, after: s.after, again: s.again, events: s.state.events })));
const unknown = capture(await unknownScenario(), s => ({ payload: s.payload }));
const doneStars = capture(doneStarsScenario(), s => ({ payload: s.payload }));
const target = new URL('./generated/task-m3b-focus.mjs', import.meta.url);
fs.mkdirSync(new URL('./generated/', import.meta.url), { recursive: true });
fs.writeFileSync(target, `// Captured by capture-m3b-focus.mjs at ${new Date().toISOString()} from the console CLI in this checkout.\n` +
  `export const cases = ${JSON.stringify(cases)};\n` +
  `export const scenarios = ${JSON.stringify(scenarios, null, 2)};\n` +
  `export const unknown = ${JSON.stringify(unknown, null, 2)};\n` +
  `export const doneStars = ${JSON.stringify(doneStars, null, 2)};\n`);
console.log('已從 CLI 擷取六案例、狀態未確認與完成分區星數的 Focus 資料。');
