import "./fixtures/isolate-env.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { panelOnly, preToolUse } from "../hooks/panel-only.mjs";

test("面板的驗收／退回與 --via panel 只能從面板來，模型的 Bash 一律擋下", () => {
  for (const command of ["node console.mjs commander-accept --round g --expect r1", "node /x/console.mjs commander-return --id r", "node console.mjs task report accept --id r --by owner --via panel", "task report accept --round g --by owner --via=panel"]) {
    assert.equal(panelOnly(command), true, command);
    assert.equal(preToolUse({ tool_input: { command } }).hookSpecificOutput.permissionDecision, "deny");
  }
  for (const command of ["node console.mjs task report accept --id r --by owner", "node console.mjs commander-say --text status", "grep -n via panel.md", "grep -rn commander-accept skills/", "git commit -m \"docs: --via panel button\"", "gh pr create --body 'adds --via panel'"]) {
    assert.equal(panelOnly(command), false, command);
    assert.equal(preToolUse({ tool_input: { command } }), null);
  }
});
