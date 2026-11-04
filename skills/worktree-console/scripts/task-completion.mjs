import fs from "node:fs";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { taskPath, fail } from "./task-store.mjs";

const GIT_TIMEOUT = 5000;
const GIT_MAX_BUFFER = 16 * 1024 * 1024;
const GIT_MERGED_STRATEGIES = ["ancestor", "squash"];
export const MECHANICAL_VERIFIERS = Object.freeze(["sha256", "git-merged"]);
export const isMechanicalVerifier = (verifier) => MECHANICAL_VERIFIERS.includes(verifier);

/** `<repo>#<branch>` plus >=7 hex commit; the verifier re-checks the shape after the schema accepted the snapshot. */
export function gitMergedPolicy(policy) {
  const target = typeof policy.target === "string" ? policy.target : "";
  const at = target.lastIndexOf("#");
  const repo = at > 0 ? target.slice(0, at) : "";
  const branch = at > 0 ? target.slice(at + 1) : "";
  const expectedCommit = policy.expectedCommit;
  const strategy = policy.strategy ?? "ancestor";
  if (!repo.startsWith("/") || !branch.trim() || typeof expectedCommit !== "string" || !/^[0-9a-f]{7,40}$/.test(expectedCommit) || !GIT_MERGED_STRATEGIES.includes(strategy)) {
    fail("INVALID_POLICY", "git-merged 條件須指定 /絕對路徑#分支、7–40 位小寫十六進位 expectedCommit 與 ancestor／squash strategy");
  }
  return { repo, branch, expectedCommit, strategy };
}
// No shell and a bounded timeout: a broken repo or a missing branch is unmet evidence, never a thrown transaction.
function gitRun(repo, args, input) {
  const result = spawnSync("git", ["-C", repo, ...args], { encoding: "utf8", timeout: GIT_TIMEOUT, maxBuffer: GIT_MAX_BUFFER, input });
  return result.error || result.status !== 0 ? null : result.stdout;
}
function patchId(diff) {
  if (diff === null) return null;
  const result = spawnSync("git", ["patch-id", "--stable"], { encoding: "utf8", timeout: GIT_TIMEOUT, maxBuffer: GIT_MAX_BUFFER, input: diff });
  if (result.error || result.status !== 0) return null;
  return result.stdout.trim().split(/\s+/)[0] || null;
}
function squashMet(repo, branch, expectedCommit, evidence) {
  for (const entry of evidence) {
    const match = /^git:([0-9a-f]{7,40})$/.exec(entry);
    if (!match) continue;
    const squash = match[1];
    if (gitRun(repo, ["merge-base", "--is-ancestor", "--end-of-options", squash, branch]) === null) continue;
    const base = gitRun(repo, ["merge-base", "--end-of-options", expectedCommit, `${squash}^`]);
    if (base === null) continue;
    const expected = patchId(gitRun(repo, ["diff", base.trim(), expectedCommit]));
    const actual = patchId(gitRun(repo, ["show", "--format=", squash]));
    if (expected && expected === actual) return true;
  }
  return false;
}
function gitMergedUnmet(policy, report) {
  const { repo, branch, expectedCommit, strategy } = gitMergedPolicy(policy);
  if (strategy === "squash") return !squashMet(repo, branch, expectedCommit, report.evidence);
  return gitRun(repo, ["merge-base", "--is-ancestor", "--end-of-options", expectedCommit, branch]) === null;
}

// Only explicit URI authorities are remote; a colon alone can belong to a local filename.
export function isRemoteEvidence(ref) {
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(ref);
}

export function currentReport(item, report) {
  return report.attemptId === item.attemptId && report.specRevision === item.specRevision;
}
function unmetMechanical(root, item, report) {
  const unmet = [];
  for (const policy of item.completionPolicy) {
    if (!isMechanicalVerifier(policy.verifier)) continue;
    if (policy.verifier === "git-merged") {
      if (gitMergedUnmet(policy, report)) unmet.push(policy.criterion);
      continue;
    }
    if (policy.evidenceType !== "file" || !/^[a-f0-9]{64}$/.test(policy.expectedSha256 ?? "")) {
      fail("INVALID_POLICY", "sha256 條件須指定 file 與 expectedSha256");
    }
    if (!report.evidence.includes(policy.target) || isRemoteEvidence(policy.target)) { unmet.push(policy.criterion); continue; }
    try {
      const file = taskPath(root, policy.target);
      const hash = createHash("sha256").update(fs.readFileSync(file)).digest("hex");
      if (hash !== policy.expectedSha256) unmet.push(policy.criterion);
    } catch (error) {
      if (error.code === "UNSAFE_PATH") throw error;
      unmet.push(policy.criterion);
    }
  }
  return unmet;
}
// sha256 and git-merged are the mechanical verifiers. Other verifier names require explicit review.
export function evaluateCompletion(root, item, report, now, review) {
  if (!currentReport(item, report)) { report.history = true; return; }
  if (item.status === "cancelled" || item.status === "done") { report.history = true; return; }
  if (report.outcome !== "success") {
    item.status = "blocked";
    item.nextAction = "修正報告指出的未滿足條件";
    return;
  }
  const unmet = unmetMechanical(root, item, report);
  const semantic = item.completionPolicy.some((policy) => !isMechanicalVerifier(policy.verifier));
  report.unmetCriteria = unmet;
  if (unmet.length) {
    item.status = "blocked";
    item.nextAction = "補足報告中的完成條件";
  } else if (semantic) {
    if (!review || typeof review.reviewer !== "string" || !review.reviewer.trim()
      || typeof review.nextAction !== "string" || !review.nextAction.trim()
      || !Number.isFinite(Date.parse(review.revisitAt)) || !/(Z|[+-]\d\d:\d\d)$/.test(review.revisitAt)
      || Date.parse(review.revisitAt) <= Date.parse(now)) fail("REVIEW_REQUIRED", "待驗收須指定驗收者、未來 revisitAt 與下一步");
    item.status = "review";
    item.review = { reviewer: review.reviewer, requestedAt: now, revisitAt: review.revisitAt, nextAction: review.nextAction, reportId: report.id };
    item.revisitAt = review.revisitAt;
    item.nextAction = review.nextAction;
  } else {
    // Name the verifier that accepted it; a sha256-only item keeps the "sha256" it always recorded.
    report.acceptance = { status: "accepted", by: [...new Set(item.completionPolicy.map((policy) => policy.verifier))].join("+"), at: now };
    item.status = "done";
    item.nextAction = "保留完成證據";
    delete item.review;
  }
}
// A pending report stops being the one to act on once its item is closed or a later current report replaced it.
export function superseded(state, report) {
  if (report.history || report.acceptance?.status !== "pending") return false;
  const item = state.items.find((entry) => entry.id === report.itemId);
  if (!item || ["done", "cancelled"].includes(item.status)) return true;
  const index = state.reports.indexOf(report);
  return state.reports.some((other, i) => i > index && other.itemId === report.itemId && !other.history);
}
export function settleReports(state) {
  for (const report of state.reports) if (superseded(state, report)) report.history = true;
}
export function propagateCompletion(state) {
  for (const group of state.items.filter((item) => item.kind === "group" && item.status !== "cancelled")) {
    const children = state.items.filter((item) => item.parentId === group.id && item.status !== "cancelled");
    if (children.length && children.every((item) => item.status === "done")) {
      group.status = "done";
      group.nextAction = "所有有效子項已完成";
    } else if (group.status === "done") {
      group.status = "queued";
      group.nextAction = "完成剩餘有效子項";
    }
  }
}
export function acceptReport(root, state, report, by, now) {
  const item = state.items.find((entry) => entry.id === report.itemId);
  if (report.history || !currentReport(item, report)) fail("STALE_REPORT", "舊報告只保留歷史，不可完成目前工作");
  if (item.status !== "review" || item.review?.reportId !== report.id || report.acceptance.status !== "pending") fail("NOT_REVIEW", "報告不是目前待驗收交付");
  if (item.review.reviewer !== by) fail("REVIEWER_MISMATCH", "必須由指定驗收者驗收");
  if (report.outcome !== "success" || report.unmetCriteria?.length || unmetMechanical(root, item, report).length) fail("UNMET_CRITERIA", "完成條件尚未滿足");
  report.acceptance = { status: "accepted", by, at: now };
  report.ack = true;
  item.status = "done";
  item.nextAction = "保留完成證據";
  delete item.review;
}
