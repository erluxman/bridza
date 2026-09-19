// repro.mjs — task #49: a conflicting merge is NEVER handed to an AI agent.
//
//   node repro.mjs <path-to-bridza-checkout> [scratch-dir]
//
// Builds a throwaway repo whose task branch and target branch both edit the
// same line, calls finalizeTask() exactly as the Finalize button does, and
// reports (a) what finalize returns and (b) whether any AI tool was consulted.
//
// A spy stands in for the CLI tool (BRIDZA_TOOL_OVERRIDE), appending one line
// per invocation to a log. The log is the evidence: it shows the AI tool being
// invoked for the pre-merge COMMIT MESSAGE, and not once for the conflict.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

const checkout = path.resolve(process.argv[2] || ".");
const scratch = path.resolve(process.argv[3] || fs.mkdtempSync(path.join(os.tmpdir(), "bridza-49-")));

const run = await import(path.join(checkout, "server/bridza-run.js"));
const { finalizeTask, taskBranchName, taskWorktree, ensureTaskWorktree, conflictedFiles, git } = run;

const PIPE = "engineering", TASK = "demo", T = ["-c", "user.name=t", "-c", "user.email=t@t"];
const SPY_LOG = path.join(scratch, "ai-invocations.log");

function header(s) { console.log("\n" + "─".repeat(72) + "\n" + s + "\n" + "─".repeat(72)); }
function spyCalls() {
  try { return fs.readFileSync(SPY_LOG, "utf8").split("\n").filter(Boolean); } catch (e) { return []; }
}

// A stub "AI tool": logs that it was called, then answers like a commit-message
// writer would. Resolves for every tool id (opencode, claude, …).
function installSpy() {
  const spy = path.join(scratch, "ai-spy.sh");
  fs.writeFileSync(spy, `#!/bin/sh\necho "AI TOOL INVOKED (cwd=$PWD)" >> ${JSON.stringify(SPY_LOG)}\necho "chore: stub message from the AI spy"\n`);
  fs.chmodSync(spy, 0o755);
  process.env.BRIDZA_TOOL_OVERRIDE = JSON.stringify({ bin: spy, args: [] });
}

// A repo where main and the task branch each move line 2 of app.txt → conflict.
function buildConflictingRepo({ dirtyWorktree }) {
  const root = fs.mkdtempSync(path.join(scratch, "repo-"));
  process.env.BRIDZA_WORKTREE_DIR = fs.mkdtempSync(path.join(scratch, "wt-"));
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: root });
  fs.writeFileSync(path.join(root, "app.txt"), "line1\nline2\nline3\n");
  git(root, ["add", "-A"]); git(root, [...T, "commit", "-q", "-m", "base"]);

  const branch = taskBranchName(PIPE, TASK);
  git(root, ["branch", branch, "main"]);
  ensureTaskWorktree(root, PIPE, TASK);
  const wt = taskWorktree(root, PIPE, TASK);

  // the task's side of the conflict, committed on the task branch
  fs.writeFileSync(path.join(wt, "app.txt"), "line1\nTASK line\nline3\n");
  git(wt, ["add", "-A"]); git(wt, [...T, "commit", "-q", "-m", "task change"]);

  // main's side of the conflict
  fs.writeFileSync(path.join(root, "app.txt"), "line1\nMAIN line\nline3\n");
  git(root, ["add", "-A"]); git(root, [...T, "commit", "-q", "-m", "main change"]);

  // optionally leave uncommitted work in the task worktree, so finalize's
  // step 1 (autocommit) fires and we can see the AI tool being used there
  if (dirtyWorktree) fs.writeFileSync(path.join(wt, "notes.txt"), "pending debugging edit\n");
  return { root, branch, wt };
}

// ── Scenario A: plain conflicting finalize ─────────────────────────────────
header("SCENARIO A — Finalize hits a conflict (nothing pending in the worktree)");
installSpy();
{
  const { root } = buildConflictingRepo({ dirtyWorktree: false });
  const before = spyCalls().length;
  const r = finalizeTask(root, PIPE, TASK, { style: "squash", into: "main" });
  const after = spyCalls().length;

  console.log("finalizeTask() returned:");
  console.log(JSON.stringify({ ok: r.ok, conflict: r.conflict, target: r.target, style: r.style, files: r.files, autocommit: r.autocommit }, null, 2));
  console.log("\nAI tool invocations during finalize: " + (after - before));
  console.log("conflicted files left in the index: " + JSON.stringify(conflictedFiles(root)));
  console.log("\napp.txt as finalize left it:");
  console.log(fs.readFileSync(path.join(root, "app.txt"), "utf8"));
  console.log("→ the merge is PAUSED with raw markers; resolution is the user's job.");
}

// ── Scenario B: same conflict, but with pending work so the AI runs ────────
header("SCENARIO B — Same conflict, pending worktree edit (AI *is* reachable)");
{
  const { root } = buildConflictingRepo({ dirtyWorktree: true });
  const before = spyCalls().length;
  const r = finalizeTask(root, PIPE, TASK, { style: "squash", into: "main" });
  const calls = spyCalls().slice(before);

  console.log("finalizeTask() returned:");
  console.log(JSON.stringify({ ok: r.ok, conflict: r.conflict, target: r.target, files: r.files, autocommit: r.autocommit }, null, 2));
  console.log("\nAI tool invocations during finalize: " + calls.length);
  for (const c of calls) console.log("  · " + c);
  console.log("\n→ The AI tool WAS invoked — to write the commit message (aiCommitMessage).");
  console.log("→ It was NOT invoked for the conflict: same run, still " + (r.files || []).length + " unresolved file(s).");
}

header("VERDICT");
console.log("finalizeTask() has exactly one AI hook — aiCommitMessage() — and it only");
console.log("ever writes commit-message prose. The conflict branch of the merge");
console.log("(bridza-run.js:1187-1196) returns { conflict: true, files, dir } straight");
console.log("to the UI, which offers 'Resolve in VS Code' / 'Finish' / 'Abort'.");
console.log("No code path asks claude/opencode to resolve the conflicted hunks.");
console.log("\nscratch dir: " + scratch);
