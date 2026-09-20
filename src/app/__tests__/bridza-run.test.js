// bridza-run.test.js — integration tests for the Bridza git core against real
// temp git repos. Worktrees are redirected outside the repo via
// BRIDZA_WORKTREE_DIR and the CLI tool is stubbed via BRIDZA_TOOL_OVERRIDE, so
// the whole flow — branch-per-task, worktree-per-task, the prompt→result commit
// timeline, parallel isolation, and finalize/merge — runs without LLM cost.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

// Each git worktree op is ~2s solo; under full-suite parallelism (multiple
// git-integration files at once) they slow several-fold. Generous timeout so
// contention doesn't flake the run.
vi.setConfig({ testTimeout: 30000, hookTimeout: 30000 });
import {
  ensureTaskBranch, ensureTaskWorktree, taskWorktree, runStage, finalizeTask, retargetTask,
  getTaskSession, setTaskSession, clearTaskSessions,
  taskTimeline, branchExists, currentBranch, git, taskBranchName, parseDiff, commitDiff, branchDiff, workingDiff,
  resolveRunnableTool, DEFAULT_STAGE_PROMPT, readTaskFile, saveTaskFile,
  finishConflict, abortConflict, pendingConflict, conflictedFiles, resolveConflictWithAi,
  taskTarget, listBranches,
} from "../../../server/bridza-run.js";
import { rel, CLI_TOOLS } from "../../../core/domain.js";

let root, wtBase;
const dirs = [];

function tmp(tag) { const d = fs.mkdtempSync(path.join(os.tmpdir(), tag)); dirs.push(d); return d; }

function makeRepo({ commit = true } = {}) {
  const d = tmp("bridza-test-");
  execFileSync("git", ["init", "-b", "main"], { cwd: d });
  if (commit) {
    fs.writeFileSync(path.join(d, "README.md"), "seed\n");
    execFileSync("git", ["add", "-A"], { cwd: d });
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-m", "init"], { cwd: d });
  }
  return d;
}

function stub(script) { process.env.BRIDZA_TOOL_OVERRIDE = JSON.stringify({ bin: "sh", args: ["-c", script] }); }

async function run(body) {
  const events = [];
  const end = await runStage(root, { tool: "claude", pipeline: "marketing", task: "task-506", stage: "research", ...body }, (e) => events.push(e));
  return { events, end };
}

beforeEach(() => {
  root = makeRepo();
  wtBase = tmp("bridza-wt-");
  process.env.BRIDZA_WORKTREE_DIR = wtBase;
});
afterEach(() => {
  delete process.env.BRIDZA_TOOL_OVERRIDE;
  delete process.env.BRIDZA_WORKTREE_DIR;
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

describe("task branch + worktree", () => {
  it("refuses outside a git repo, in an empty repo, and on bad refs", () => {
    expect(ensureTaskBranch(tmp("bridza-plain-"), "p", "t").error).toMatch(/not a git repository/);
    expect(ensureTaskBranch(makeRepo({ commit: false }), "p", "t").error).toMatch(/no commits yet/);
    expect(ensureTaskBranch(root, "  ", "t").ok).toBe(false);
    expect(ensureTaskBranch(root, "p", "??").ok).toBe(false);
  });

  it("creates bridza/<pipeline>/<task> idempotently, forked from main", () => {
    const a = ensureTaskBranch(root, "marketing", "task-506");
    expect(a).toEqual({ ok: true, branch: "bridza/marketing/task-506" });
    expect(ensureTaskBranch(root, "marketing", "task-506")).toEqual(a);
  });

  it("the worktree lives OUTSIDE the repo and is checked out to the task branch", () => {
    const w = ensureTaskWorktree(root, "marketing", "task-506");
    expect(w.worktree).toBe(taskWorktree(root, "marketing", "task-506"));
    expect(w.worktree.startsWith(path.resolve(root))).toBe(false);   // not nested in the repo
    expect(fs.existsSync(path.join(w.worktree, ".git"))).toBe(true);
    expect(currentBranch(w.worktree)).toBe("bridza/marketing/task-506");
  });
});

describe("runStage — one commit per stage", () => {
  it("commits exactly ONE commit for the stage, and never touches the user's tree", async () => {
    stub(`echo working...; echo brief > ${rel.stageOutputs("marketing", "task-506", "research")}/brief.md; echo done`);
    const { events, end } = await run({});
    expect(events[0].t).toBe("meta");
    expect(events[0].branch).toBe("bridza/marketing/task-506");
    expect(events.some((e) => e.t === "out" && /working/.test(e.d))).toBe(true);
    const commitPhases = events.filter((e) => e.t === "commit").map((e) => e.phase);
    expect(commitPhases).toEqual(["result"]);
    expect(end).toMatchObject({ exit: 0, status: "done" });
    expect(end.files).toContain(`${rel.stageOutputs("marketing", "task-506", "research")}/brief.md`);

    // ONE commit ahead of main, by the bridza author, prompt in the body
    const subjects = git(root, ["log", "--format=%an%x1f%s", "main..bridza/marketing/task-506"]).trim().split("\n");
    expect(subjects.map((l) => l.split("\x1f")[1])).toEqual([
      "bridza(marketing/task-506/research): done · claude · exit 0 · 1 file",
    ]);
    expect(subjects.every((l) => l.split("\x1f")[0] === "bridza")).toBe(true);

    // the user's checkout is untouched
    expect(currentBranch(root)).toBe("main");
    expect(git(root, ["status", "--porcelain"]).trim()).toBe("");
    expect(fs.existsSync(path.join(root, ".bridza"))).toBe(false);
  });

  it("records per-stage tracking + the run record in the task metadata", async () => {
    stub("echo x > out.txt");
    await run({ prompt: "do research" });
    const meta = JSON.parse(git(root, ["show", `bridza/marketing/task-506:${rel.taskMeta("marketing", "task-506")}`]));
    const track = meta.tracking.research;
    expect(track.status).toBe("done");
    expect(track.runs).toHaveLength(1);
    expect(track.runs[0]).toMatchObject({ tool: "claude", prompt: "do research", status: "done", exit: 0 });
  });

  it("folds wall-clock time into metadata and writes a browsable task README on the branch", async () => {
    stub(`echo x > ${rel.stageOutputs("marketing", "task-506", "research")}/brief.md`);
    await run({ prompt: "do research", wallSeconds: 300, stageName: "Research", taskTitle: "My Task" });
    const B = "bridza/marketing/task-506";
    const meta = JSON.parse(git(root, ["show", `${B}:${rel.taskMeta("marketing", "task-506")}`]));
    expect(meta.tracking.research.seconds).toBe(300);            // wall-clock dominated the 0s stub run
    const readme = git(root, ["show", `${B}:${rel.task("marketing", "task-506")}/README.md`]);
    expect(readme).toContain("My Task");
    expect(readme).toContain("do research");                     // the prompt is browsable (Asked), not just in JSON
    expect(readme).toContain("research — ✅ done");              // per-stage story line with status glyph
    expect(readme).toContain("5m 0s");                           // wall-clock rendered human-readable (was 300s)
  });

  it("a re-run REPLACES the stage's single commit — files and run history are kept", async () => {
    stub("echo one > a.txt");
    await run({});
    stub("echo two > b.txt");
    await run({});
    const tl = taskTimeline(root, "marketing", "task-506");
    expect(tl.commits).toHaveLength(1);   // still ONE commit for the stage
    expect(tl.commits[0].subject).toBe("bridza(marketing/task-506/research): done · claude · exit 0 · 2 files");
    // the soft reset kept the first run's files AND both run records + prompts
    const tree = git(root, ["ls-tree", "-r", "--name-only", "bridza/marketing/task-506"]);
    expect(tree).toContain("a.txt");
    expect(tree).toContain("b.txt");
    const meta = JSON.parse(git(root, ["show", `bridza/marketing/task-506:${rel.taskMeta("marketing", "task-506")}`]));
    expect(meta.tracking.research.runs).toHaveLength(2);
  });

  // #6 — only a fully-complete stage is committed. A failed run must NOT add a
  // commit; the timeline stays a clean sequence of done stages (no error commits).
  it("a failed run adds NO commit — the timeline only carries done stages", async () => {
    stub("echo partial > junk.txt; exit 3");
    const { end } = await run({});
    expect(end).toMatchObject({ exit: 3, status: "failed", errorKind: "exit", resultCommit: null });
    // no commit ahead of main for this task branch (the failure left no trace)
    const log = git(root, ["log", "--format=%s", "main..bridza/marketing/task-506"]).trim();
    expect(log).toBe("");
    // a subsequent SUCCESSFUL run commits exactly one done stage commit
    stub("echo good > out.txt");
    const { end: ok } = await run({});
    expect(ok.status).toBe("done");
    const subjects = git(root, ["log", "--format=%s", "main..bridza/marketing/task-506"]).trim().split("\n");
    expect(subjects).toEqual(["bridza(marketing/task-506/research): done · claude · exit 0 · 1 file"]);
  });

  it("cmd.shell gates run in the worktree after the tool; their changes are committed", async () => {
    stub("echo src > main.txt");
    const { events, end } = await run({ stage: "build", shell: ["cat main.txt main.txt > double.txt", "echo checked"] });
    const cmds = events.filter((e) => e.t === "cmd").map((e) => e.cmd);
    expect(cmds[0]).toMatch(/^sh -c /);   // the tool invocation itself is surfaced first
    expect(cmds.slice(1)).toEqual(["cat main.txt main.txt > double.txt", "echo checked"]);
    expect(end.exit).toBe(0);
    expect(end.files).toEqual(expect.arrayContaining(["double.txt", "main.txt"]));
  });

  it("a failing cmd.shell fails the run with errorKind 'shell'", async () => {
    stub("echo src > main.txt");
    const { end } = await run({ stage: "build", shell: ["exit 7"] });
    expect(end).toMatchObject({ exit: 7, status: "failed", errorKind: "shell" });
    expect(end.error).toContain("exit 7");
  });

  it("unknown tool and bad refs fail with typed errors", async () => {
    delete process.env.BRIDZA_TOOL_OVERRIDE;
    expect((await run({ tool: "nope" })).end.errorKind).toBe("unknown-tool");
    stub("true");
    expect((await run({ task: "!!" })).end.errorKind).toBe("bad-ref");
  });

  // #11 — a stage with no typed prompt must still run (off its system prompt +
  // upstream outputs), never error on empty input.
  it("an empty prompt still runs the stage instead of erroring", async () => {
    stub(`echo x > ${rel.stageOutputs("marketing", "task-506", "research")}/out.md`);
    const { end } = await run({ prompt: "" });
    expect(end).toMatchObject({ exit: 0, status: "done" });
    const plog = git(root, ["show", `bridza/marketing/task-506:${rel.stage("marketing", "task-506", "research")}/prompts.md`]);
    expect(plog).toContain("no prompt text");   // record still notes the empty input…
    expect(DEFAULT_STAGE_PROMPT.trim().length).toBeGreaterThan(0);  // …but a real default is sent to the tool
  });
});

// #4/#5 — the configured tool may not be installed; fall back to an installed
// CLI agent rather than dying with ENOENT and stopping the Automate chain.
describe("tool resolution + fallback", () => {
  afterEach(() => { delete process.env.BRIDZA_TOOL_OVERRIDE; });

  it("registry ships codex and gemini, and each folds prompt + system into its args", () => {
    for (const id of ["opencode", "codex", "gemini"]) {
      const t = CLI_TOOLS.find((x) => x.id === id);
      expect(t, id).toBeTruthy();
      const args = t.args({ prompt: "PROMPTBODY", system: "SYS", model: "" });
      expect(args.join(" ")).toContain("PROMPTBODY");
      expect(args.join(" ")).toContain("SYS");   // no --system flag → folded into the message
    }
  });

  it("keeps the configured tool when it is installed", () => {
    delete process.env.BRIDZA_TOOL_OVERRIDE;
    const r = resolveRunnableTool("opencode", () => true);
    expect(r).toMatchObject({ toolId: "opencode" });
    expect(r.fellBackFrom).toBeUndefined();
  });

  it("falls back to an installed tool when the configured one is missing", () => {
    delete process.env.BRIDZA_TOOL_OVERRIDE;
    // opencode missing, claude present → substitute claude, remember the origin
    const r = resolveRunnableTool("opencode", (bin) => bin === "claude");
    expect(r.toolId).toBe("claude");
    expect(r.fellBackFrom).toBe("opencode");
  });

  it("reports no-tool (not ENOENT) when nothing is installed", () => {
    delete process.env.BRIDZA_TOOL_OVERRIDE;
    const r = resolveRunnableTool("opencode", () => false);
    expect(r.tool).toBeUndefined();
    expect(r.error).toMatch(/no CLI agent installed/);
  });

  it("unknown tool ids report an unknown-tool error", () => {
    delete process.env.BRIDZA_TOOL_OVERRIDE;
    expect(resolveRunnableTool("nope", () => true).error).toMatch(/unknown tool/);
  });
});

// #1 — read + edit an output file, committing as a new commit or an amend.
describe("file editor — read + save", () => {
  const P = `${rel.stageOutputs("marketing", "task-506", "research")}/note.md`;
  const count = () => Number(git(root, ["rev-list", "--count", "bridza/marketing/task-506"]).trim());

  it("reads a file, saves it as a NEW commit, then AMENDS the tip", async () => {
    stub(`echo hello > ${P}`);
    await run({});   // one done commit carrying note.md
    expect(readTaskFile(root, { pipeline: "marketing", task: "task-506", path: P })).toMatchObject({ ok: true, exists: true });
    expect(readTaskFile(root, { pipeline: "marketing", task: "task-506", path: P }).content).toMatch(/hello/);

    const before = count();
    const sv = saveTaskFile(root, { pipeline: "marketing", task: "task-506", path: P, content: "edited body\n", message: "edit note" });
    expect(sv).toMatchObject({ ok: true, committed: true, amended: false });
    expect(count()).toBe(before + 1);                 // NEW commit added
    expect(git(root, ["show", `bridza/marketing/task-506:${P}`])).toMatch(/edited body/);

    const at = count();
    const sv2 = saveTaskFile(root, { pipeline: "marketing", task: "task-506", path: P, content: "amended body\n", amend: true });
    expect(sv2).toMatchObject({ ok: true, committed: true, amended: true });
    expect(count()).toBe(at);                          // amend keeps the commit count
    expect(git(root, ["show", `bridza/marketing/task-506:${P}`])).toMatch(/amended body/);
  });

  it("rejects path traversal and no-ops an unchanged save", async () => {
    stub("echo x > a.txt");
    await run({});
    expect(readTaskFile(root, { pipeline: "marketing", task: "task-506", path: "../../etc/passwd" }).ok).toBe(false);
    expect(saveTaskFile(root, { pipeline: "marketing", task: "task-506", path: "/etc/passwd", content: "x" }).ok).toBe(false);
    expect(saveTaskFile(root, { pipeline: "marketing", task: "task-506", path: "a.txt", content: "x\n" }))
      .toMatchObject({ ok: true, committed: false, unchanged: true });
  });
});

describe("commit diff (file changes viewer)", () => {
  it("parseDiff parses files, hunks and +/- counts", () => {
    const patch = ["diff --git a/foo.md b/foo.md", "--- a/foo.md", "+++ b/foo.md",
      "@@ -1,2 +1,3 @@ ctx", " keep", "-old", "+new1", "+new2"].join("\n");
    const files = parseDiff(patch);
    expect(files).toHaveLength(1);
    expect(files[0]).toMatchObject({ path: "foo.md", add: 2, del: 1 });
    expect(files[0].hunks[0].lines.map((l) => l.t)).toEqual([" ", "-", "+", "+"]);
  });

  it("branchDiff returns the whole branch's cumulative changes vs main", async () => {
    stub(`echo a > ${rel.stageOutputs("marketing", "task-506", "research")}/brief.md`);
    await run({ stage: "research" });
    stub("echo b > plan.md");
    await run({ stage: "planning" });
    const d = branchDiff(root, "marketing", "task-506");
    expect(d.ok).toBe(true);
    expect(d.base).toBe("main");
    const paths = d.files.map((f) => f.path);
    expect(paths).toContain(`${rel.stageOutputs("marketing", "task-506", "research")}/brief.md`);
    expect(paths).toContain("plan.md");                  // both stages' changes in one diff
  });

  it("commitDiff returns a stage run's file changes from the task branch", async () => {
    stub(`echo "a line" > ${rel.stageOutputs("marketing", "task-506", "research")}/brief.md`);
    const { end } = await run({});
    const d = commitDiff(root, end.resultCommit);
    expect(d.ok).toBe(true);
    const f = d.files.find((x) => x.path.endsWith("brief.md"));
    expect(f).toBeTruthy();
    expect(f.add).toBeGreaterThan(0);
  });
});

describe("parallel tasks are isolated", () => {
  it("two tasks get independent branches + worktrees that don't see each other's work", async () => {
    stub("echo aaa > a.txt");
    await run({ task: "task-1" });
    stub("echo bbb > b.txt");
    await run({ task: "task-2" });

    expect(branchExists(root, "bridza/marketing/task-1")).toBe(true);
    expect(branchExists(root, "bridza/marketing/task-2")).toBe(true);
    expect(taskWorktree(root, "marketing", "task-1")).not.toBe(taskWorktree(root, "marketing", "task-2"));

    const t1 = git(root, ["ls-tree", "-r", "--name-only", "bridza/marketing/task-1"]);
    const t2 = git(root, ["ls-tree", "-r", "--name-only", "bridza/marketing/task-2"]);
    expect(t1).toContain("a.txt");
    expect(t1).not.toContain("b.txt");      // task-1 never saw task-2's output
    expect(t2).toContain("b.txt");
    expect(t2).not.toContain("a.txt");
  });
});

describe("full worktree checkout (runnable in parallel)", () => {
  it("materialises the WHOLE tree, not just the working dir", () => {
    fs.mkdirSync(path.join(root, "Marketing"));
    fs.writeFileSync(path.join(root, "Marketing", "keep.txt"), "in\n");
    fs.mkdirSync(path.join(root, "ios"));
    fs.writeFileSync(path.join(root, "ios", "App.swift"), "app\n");
    execFileSync("git", ["add", "-A"], { cwd: root });
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-m", "dirs"], { cwd: root });

    const w = ensureTaskWorktree(root, "marketing", "task-506", { workingDir: "Marketing" });
    expect(fs.existsSync(path.join(w.worktree, "Marketing", "keep.txt"))).toBe(true);
    expect(fs.existsSync(path.join(w.worktree, "ios", "App.swift"))).toBe(true);   // present — full checkout, runnable
  });
});

describe("finalize → merge into main", () => {
  it("squash-merges the task branch into main (in the user's clean checkout)", async () => {
    stub(`echo final > ${rel.stageOutputs("marketing", "task-506", "research")}/brief.md`);
    await run({});
    expect(fs.existsSync(path.join(root, ".bridza"))).toBe(false);   // not on main yet

    const r = finalizeTask(root, "marketing", "task-506", { style: "squash" });
    expect(r.ok).toBe(true);
    expect(r.target).toBe("main");
    // main now carries the task's output, as a single squash commit
    expect(git(root, ["log", "-1", "--format=%s", "main"]).trim()).toBe("bridza: finalize marketing/task-506 → main");
    expect(fs.existsSync(path.join(root, ".bridza", "pipelines", "marketing", "task-506", "research", "outputs", "brief.md"))).toBe(true);
    expect(currentBranch(root)).toBe("main");
  });

  it("auto-commits the task worktree's pending edits (opencode message) before merging", async () => {
    stub("echo seed > out.md");
    await run({});                                            // creates the worktree + a commit
    const wt = taskWorktree(root, "marketing", "task-506");
    fs.writeFileSync(path.join(wt, "debug.txt"), "a hand edit while debugging\n");   // user's uncommitted work
    stub("echo 'tweak: adjust debug output'");                // opencode message generator (stubbed)
    const r = finalizeTask(root, "marketing", "task-506", { style: "squash" });
    expect(r.ok).toBe(true);
    expect(r.autocommit).toMatchObject({ committed: true });
    expect(r.autocommit.message).toContain("tweak: adjust debug output");
    expect(fs.existsSync(path.join(root, "debug.txt"))).toBe(true);   // landed on main via the auto-commit + merge
  });

  it("a dirty main checkout returns needsResolve + a working diff (UI shows the dialog)", async () => {
    stub("echo x > out.txt");
    await run({});
    fs.writeFileSync(path.join(root, "dirty.txt"), "uncommitted\n");
    const r = finalizeTask(root, "marketing", "task-506");
    expect(r.ok).toBeFalsy();
    expect(r.needsResolve).toBe(true);
    expect(workingDiff(root).untracked).toContain("dirty.txt");
  });

  it("resolveMain 'commit' commits the dirty main (given message) then merges", async () => {
    stub("echo x > out.txt");
    await run({});
    fs.writeFileSync(path.join(root, "wip.txt"), "work in progress\n");
    const r = finalizeTask(root, "marketing", "task-506", { resolveMain: "commit", mainCommitMessage: "save wip" });
    expect(r.ok).toBe(true);
    expect(r.mainResolved).toMatchObject({ action: "commit", message: "save wip" });
    expect(fs.existsSync(path.join(root, "wip.txt"))).toBe(true);          // committed, then merged
    expect(git(root, ["status", "--porcelain"]).trim()).toBe("");          // main clean after
  });

  it("resolveMain 'stash' stashes the dirty main then merges (recoverable)", async () => {
    stub("echo x > out.txt");
    await run({});
    fs.writeFileSync(path.join(root, "wip2.txt"), "stash me\n");
    const r = finalizeTask(root, "marketing", "task-506", { resolveMain: "stash" });
    expect(r.ok).toBe(true);
    expect(r.mainResolved).toMatchObject({ action: "stash" });
    expect(fs.existsSync(path.join(root, "wip2.txt"))).toBe(false);        // stashed away
    expect(git(root, ["stash", "list"])).toContain("stashed before finalize");
  });

  it("merge style keeps task commits as a merge commit", async () => {
    stub("echo x > out.txt");
    await run({});
    const r = finalizeTask(root, "marketing", "task-506", { style: "merge" });
    expect(r.ok).toBe(true);
    expect(git(root, ["log", "-1", "--format=%s", "main"]).trim()).toBe("bridza: finalize marketing/task-506 → main");
    // the task branch's own commits are reachable from main (true merge, not squash)
    expect(git(root, ["branch", "--contains", taskBranchName("marketing", "task-506"), "--list", "main"]).trim()).toContain("main");
  });
});

describe("finalize → merge conflict", () => {
  // A task branch whose app.txt and main's app.txt both move, so a squash into
  // main conflicts. Returns the diverge already committed on both sides.
  const diverge = () => {
    fs.writeFileSync(path.join(root, "app.txt"), "line1\nline2\nline3\n");
    git(root, ["add", "-A"]);
    git(root, ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-m", "base"]);
    stub("echo x > out.txt");
    return run({});                                            // task worktree + branch commit, fork from main
  };
  const t = ["-c", "user.name=t", "-c", "user.email=t@t"];

  it("returns a conflict (not a generic failure) and resolves it IN PLACE, app-driven", async () => {
    await diverge();
    const wt = taskWorktree(root, "marketing", "task-506");
    fs.writeFileSync(path.join(wt, "app.txt"), "line1\ntask line\nline3\n");
    git(wt, ["add", "-A"]); git(wt, [...t, "commit", "-m", "task change"]);
    fs.writeFileSync(path.join(root, "app.txt"), "line1\nmain line\nline3\n");
    git(root, ["add", "-A"]); git(root, [...t, "commit", "-m", "main change"]);

    const r = finalizeTask(root, "marketing", "task-506", { style: "squash" });
    expect(r.ok).toBe(false);
    expect(r.conflict).toBe(true);
    expect(r.files).toEqual(["app.txt"]);
    expect(r.dir).toBe(root);                                  // the merge is paused in main's checkout
    // the conflict survives with a real unmerged index + markers, ready for VS Code
    expect(git(root, ["ls-files", "-u"]).trim().split("\n")).toHaveLength(3);
    expect(fs.readFileSync(path.join(root, "app.txt"), "utf8")).toContain("<<<<<<< HEAD");
    // the "dirty main" dialog can no longer show (or commit) marker text
    const wd = workingDiff(root);
    expect(wd.conflicts).toEqual(["app.txt"]);
    expect(wd.files.every((f) => f.path !== "")).toBe(true);

    // resolve like VS Code does (pick a side, stage it), then finish from the app
    fs.writeFileSync(path.join(root, "app.txt"), "line1\nmerged line\nline3\n");
    git(root, ["add", "app.txt"]);
    const f = finishConflict(root, { dir: root, pipeline: "marketing", task: "task-506", target: "main" });
    expect(f.ok).toBe(true);
    expect(f.target).toBe("main");
    expect(git(root, ["status", "--porcelain"]).trim()).toBe("");
    expect(git(root, ["show", "HEAD:app.txt"]).trim()).toBe("line1\nmerged line\nline3");
  });

  it("keeps the conflict worktree OUT-OF-PLACE and finishes it without touching the user's checkout", async () => {
    await diverge();
    const wt = taskWorktree(root, "marketing", "task-506");
    fs.writeFileSync(path.join(wt, "app.txt"), "line1\ntask line\nline3\n");
    git(wt, ["add", "-A"]); git(wt, [...t, "commit", "-m", "task change"]);
    fs.writeFileSync(path.join(root, "app.txt"), "line1\nmain line\nline3\n");
    git(root, ["add", "-A"]); git(root, [...t, "commit", "-m", "main change"]);
    git(root, ["checkout", "-qb", "feature-x"]);               // user's checkout sits on another branch

    const r = finalizeTask(root, "marketing", "task-506", { style: "squash" });
    expect(r.ok).toBe(false);
    expect(r.conflict).toBe(true);
    expect(r.files).toEqual(["app.txt"]);
    expect(r.dir).not.toBe(root);
    const mwt = r.dir;
    // THE fix for the destroyed-evidence bug: the worktree that holds the merge
    // is KEPT, not cleaned up, and the app knows exactly where the conflict is.
    expect(fs.existsSync(path.join(mwt, ".git"))).toBe(true);
    expect(git(mwt, ["ls-files", "-u"]).trim().split("\n")).toHaveLength(3);

    // resolving it and finishing advances main; the user's checkout is untouched
    fs.writeFileSync(path.join(mwt, "app.txt"), "line1\nmerged line\nline3\n");
    git(mwt, ["add", "app.txt"]);
    const f = finishConflict(root, { dir: mwt, pipeline: "marketing", task: "task-506", target: "main" });
    expect(f.ok).toBe(true);
    expect(f.target).toBe("main");
    expect(fs.existsSync(path.join(mwt, ".git"))).toBe(false); // finished worktree torn down
    expect(currentBranch(root)).toBe("feature-x");
    expect(git(root, ["show", "main:app.txt"]).trim()).toBe("line1\nmerged line\nline3");
  });

  it("a second finalize re-surfaces (never destroys) the pending conflict, then finishes once resolved", async () => {
    await diverge();
    const wt = taskWorktree(root, "marketing", "task-506");
    fs.writeFileSync(path.join(wt, "app.txt"), "line1\ntask line\nline3\n");
    git(wt, ["add", "-A"]); git(wt, [...t, "commit", "-m", "task change"]);
    fs.writeFileSync(path.join(root, "app.txt"), "line1\nmain line\nline3\n");
    git(root, ["add", "-A"]); git(root, [...t, "commit", "-m", "main change"]);
    git(root, ["checkout", "-qb", "feature-x"]);

    const r1 = finalizeTask(root, "marketing", "task-506", { style: "squash" });
    expect(r1.conflict).toBe(true);
    const mwt = r1.dir;
    // clicking Finalize again mid-conflict must NOT remove the worktree →
    // re-run returns the same conflict instead of destroying it
    const r2 = finalizeTask(root, "marketing", "task-506", { style: "squash" });
    expect(r2.conflict).toBe(true);
    expect(r2.dir).toBe(mwt);
    expect(fs.existsSync(path.join(mwt, ".git"))).toBe(true);
    expect(pendingConflict(root, "main")).toEqual({ dir: mwt, files: ["app.txt"], target: "main" });
    // stash (the old "resolve dirty main" escape) can't run against a conflict
    expect(finalizeTask(root, "marketing", "task-506", { style: "squash", resolveMain: "stash" }).conflict).toBe(true);

    // finalizing into a DIFFERENT branch must not delete the paused merge
    git(root, ["branch", "release", "main"]);
    const rx = finalizeTask(root, "marketing", "task-506", { style: "squash", into: "release" });
    expect(rx.conflict).toBe(true);
    expect(rx.target).toBe("main");
    expect(rx.dir).toBe(mwt);
    expect(git(mwt, ["ls-files", "-u"]).trim().split("\n")).toHaveLength(3);

    // resolve the markers, then the next Finalize simply lands the merge
    fs.writeFileSync(path.join(mwt, "app.txt"), "line1\nmerged line\nline3\n");
    git(mwt, ["add", "app.txt"]);
    const r3 = finalizeTask(root, "marketing", "task-506", { style: "squash" });
    expect(r3.ok).toBe(true);
    expect(git(root, ["show", "main:app.txt"]).trim()).toBe("line1\nmerged line\nline3");
    expect(fs.existsSync(path.join(mwt, ".git"))).toBe(false);
  });

  it("finishConflict refuses while files are still unmerged; abortConflict cancels cleanly", async () => {
    await diverge();
    const wt = taskWorktree(root, "marketing", "task-506");
    fs.writeFileSync(path.join(wt, "app.txt"), "line1\ntask line\nline3\n");
    git(wt, ["add", "-A"]); git(wt, [...t, "commit", "-m", "task change"]);
    fs.writeFileSync(path.join(root, "app.txt"), "line1\nmain line\nline3\n");
    git(root, ["add", "-A"]); git(root, [...t, "commit", "-m", "main change"]);

    const r = finalizeTask(root, "marketing", "task-506", { style: "squash" });
    expect(r.conflict).toBe(true);
    expect(finishConflict(root, { dir: root }).stillConflicting).toBe(true);   // not resolved yet
    const a = abortConflict(root, { dir: root });
    expect(a.ok).toBe(true);
    expect(git(root, ["status", "--porcelain"]).trim()).toBe("");               // main restored, clean
    expect(conflictedFiles(root)).toEqual([]);
    expect(git(root, ["show", "HEAD:app.txt"]).trim()).toBe("line1\nmain line\nline3");

    // out-of-place: abort just deletes the throwaway worktree
    git(root, ["checkout", "-qb", "feature-x"]);
    const r2 = finalizeTask(root, "marketing", "task-506", { style: "squash" });
    expect(r2.conflict).toBe(true);
    const mwt = r2.dir;
    expect(abortConflict(root, { dir: mwt }).ok).toBe(true);
    expect(fs.existsSync(path.join(mwt, ".git"))).toBe(false);
    expect(currentBranch(root)).toBe("feature-x");
    expect(git(root, ["show", "main:app.txt"]).trim()).toBe("line1\nmain line\nline3");  // main untouched
  });

  // #49 — "when merging to main hits a conflict, merge it with an AI agent
  // rather than hard commands". The agent is a BUTTON in the conflict dialog
  // (POST /conflict/ai-resolve → resolveConflictWithAi), streaming its work; VS
  // Code / Finish / Abort survive untouched beside it. Every agent below is a
  // shell stub via BRIDZA_TOOL_OVERRIDE — no LLM is called.
  const bothSidesMove = async () => {
    await diverge();
    const wt = taskWorktree(root, "marketing", "task-506");
    fs.writeFileSync(path.join(wt, "app.txt"), "line1\ntask line\nline3\n");
    git(wt, ["add", "-A"]); git(wt, [...t, "commit", "-m", "task change"]);
    fs.writeFileSync(path.join(root, "app.txt"), "line1\nmain line\nline3\n");
    git(root, ["add", "-A"]); git(root, [...t, "commit", "-m", "main change"]);
  };
  // an agent that does the job: writes the merged content, stages it
  const RESOLVES = "printf 'line1\\nmerged by agent\\nline3\\n' > app.txt && git add app.txt";
  // what the dialog's "Fix with AI" button does, with the conflict payload
  // finalize just handed it. Collects the streamed events the UI renders.
  const fixWithAi = async (c, extra = {}) => {
    const events = [];
    const h = resolveConflictWithAi(root, { dir: c.dir, pipeline: "marketing", task: "task-506", target: c.target, message: c.message, ...extra }, (e) => events.push(e));
    return { events, end: await h.done, out: events.filter((e) => e.t === "out").map((e) => e.d).join("") };
  };

  it("hands the conflict to the DIALOG — finalize never runs an agent behind the user's back", async () => {
    await bothSidesMove();
    stub(RESOLVES);                                            // would resolve — must not be run by finalize

    const r = finalizeTask(root, "marketing", "task-506", { style: "squash" });
    expect(r.conflict).toBe(true);
    expect(r.detached).toBe(false);                            // the dialog may offer "Fix with AI"
    expect(r.message).toContain("bridza: finalize marketing/task-506");   // the subject an AI/Finish resolution commits under
    expect(fs.readFileSync(path.join(root, "app.txt"), "utf8")).toContain("<<<<<<< HEAD");
    expect(git(root, ["log", "-1", "--format=%s", "main"]).trim()).toBe("main change");   // nothing landed
  });

  it("an agent resolves the conflict IN PLACE and the merge lands — its work streams while it runs", async () => {
    await bothSidesMove();
    const c = finalizeTask(root, "marketing", "task-506", { style: "squash" });
    stub(RESOLVES + " && echo 'agent: merged both sides'");

    const { end, out, events } = await fixWithAi(c);
    expect(end.ok).toBe(true);
    expect(end).toMatchObject({ files: ["app.txt"], target: "main" });
    // the progress the dialog renders: the command, the agent's own output, the verdict
    expect(events.some((e) => e.t === "cmd")).toBe(true);
    expect(out).toContain("agent: merged both sides");
    expect(out).toContain("merge committed → main");
    expect(events[events.length - 1]).toMatchObject({ t: "end", ok: true });
    // …and the merge is really committed before "done" is ever shown
    expect(git(root, ["show", "HEAD:app.txt"]).trim()).toBe("line1\nmerged by agent\nline3");
    expect(git(root, ["log", "-1", "--format=%s", "main"]).trim()).toBe("bridza: finalize marketing/task-506 → main");
    expect(conflictedFiles(root)).toEqual([]);
    expect(git(root, ["status", "--porcelain"]).trim()).toBe("");   // nothing left behind
    expect(pendingConflict(root, "main")).toBe(null);
  });

  it("an agent resolves the OUT-OF-PLACE merge too; the worktree is torn down, the user's checkout untouched", async () => {
    await bothSidesMove();
    git(root, ["checkout", "-qb", "feature-x"]);               // user sits on another branch
    const c = finalizeTask(root, "marketing", "task-506", { style: "squash" });
    expect(c.dir).not.toBe(root);
    stub(RESOLVES);

    const { end } = await fixWithAi(c);
    expect(end.ok).toBe(true);
    expect(end.files).toEqual(["app.txt"]);
    expect(git(root, ["show", "main:app.txt"]).trim()).toBe("line1\nmerged by agent\nline3");
    expect(currentBranch(root)).toBe("feature-x");
    expect(fs.existsSync(path.join(wtBase, "_finalize", ".git"))).toBe(false);
    expect(pendingConflict(root, "main")).toBe(null);
  });

  // The index can LIE: `git add` on a file full of markers clears its unmerged
  // entry. Success is judged on CONTENT, or the dialog would commit `<<<<<<<`.
  it("never counts a merge as resolved while conflict markers remain, even when the agent staged the file", async () => {
    await bothSidesMove();
    const c = finalizeTask(root, "marketing", "task-506", { style: "squash" });
    stub("printf 'stray edit\\n' >> app.txt && git add app.txt");   // edits + stages, resolves nothing

    const { end, out } = await fixWithAi(c);
    expect(end).toMatchObject({ ok: false, reason: "unresolved", files: ["app.txt"] });
    expect(out).toContain("markers are still in the files");
    expect(fs.readFileSync(path.join(root, "app.txt"), "utf8")).toContain("<<<<<<<");
    expect(git(root, ["log", "-1", "--format=%s", "main"]).trim()).toBe("main change");   // nothing landed
  });

  it("an agent that touches nothing is not a resolution — the conflict is handed back untouched", async () => {
    await bothSidesMove();
    const c = finalizeTask(root, "marketing", "task-506", { style: "squash" });
    stub("true");                                              // exits 0, changes nothing

    const { end } = await fixWithAi(c);
    expect(end).toMatchObject({ ok: false, reason: "unresolved", left: ["app.txt"] });
    expect(git(root, ["ls-files", "-u"]).trim().split("\n")).toHaveLength(3);
  });

  it("an agent that fails leaves the conflict exactly as git left it — VS Code + Finish still work", async () => {
    await bothSidesMove();
    const c = finalizeTask(root, "marketing", "task-506", { style: "squash" });
    expect(c.dir).toBe(root);
    stub("echo 'boom' >&2; exit 1");                           // the agent ran and died

    const { end, out } = await fixWithAi(c);
    expect(end).toMatchObject({ ok: false, reason: "agent-failed" });
    expect(out).toContain("boom");                             // stderr streams too, so the user sees WHY
    // the unmerged index is INTACT — a failed attempt must not stage anything,
    // or VS Code's 3-way merge editor has nothing to run on
    expect(git(root, ["ls-files", "-u"]).trim().split("\n")).toHaveLength(3);
    expect(fs.readFileSync(path.join(root, "app.txt"), "utf8")).toContain("<<<<<<< HEAD");

    // the human fallback the reporter asked to keep
    fs.writeFileSync(path.join(root, "app.txt"), "line1\nmerged by hand\nline3\n");
    git(root, ["add", "app.txt"]);
    const f = finishConflict(root, { dir: root, pipeline: "marketing", task: "task-506", target: "main" });
    expect(f.ok).toBe(true);
    expect(git(root, ["show", "main:app.txt"]).trim()).toBe("line1\nmerged by hand\nline3");
  });

  it("stopping the agent mid-merge kills it and leaves the conflict exactly as git left it", async () => {
    await bothSidesMove();
    const c = finalizeTask(root, "marketing", "task-506", { style: "squash" });
    stub("sleep 30; " + RESOLVES);                             // still working when the user hits Stop

    const h = resolveConflictWithAi(root, { dir: c.dir, pipeline: "marketing", task: "task-506", target: c.target }, () => { });
    await new Promise((r) => setTimeout(r, 300));
    h.kill();
    expect(await h.done).toMatchObject({ ok: false, reason: "stopped" });
    expect(git(root, ["ls-files", "-u"]).trim().split("\n")).toHaveLength(3);
    expect(fs.readFileSync(path.join(root, "app.txt"), "utf8")).toContain("<<<<<<< HEAD");
  });

  // A paused REBASE sits on a DETACHED HEAD: finishConflict would commit the
  // resolution off the target branch entirely, so the agent is never let near
  // it. The state is built by hand here — `finalizeTask({style:"rebase"})` can't
  // currently reach a conflict in-place at all (it rebases a branch that is
  // already checked out in the task's worktree, which git refuses outright —
  // a pre-existing bug, see fix.md "Known, untouched").
  it("never resolves a merge paused on a DETACHED HEAD — it can't be committed onto the target", async () => {
    await bothSidesMove();
    git(root, ["checkout", "-q", "--detach", "main"]);
    try { git(root, [...t, "merge", "--squash", taskBranchName("marketing", "task-506")]); } catch (e) { /* conflicts, as intended */ }
    expect(conflictedFiles(root)).toEqual(["app.txt"]);
    expect(currentBranch(root)).toBe("");                      // nothing to commit onto
    stub(RESOLVES);                                            // would resolve — must never run

    const { end } = await fixWithAi({ dir: root, target: "main" });
    expect(end).toMatchObject({ ok: false, reason: "detached" });
    expect(fs.readFileSync(path.join(root, "app.txt"), "utf8")).toContain("<<<<<<<");   // agent never ran
    expect(git(root, ["log", "-1", "--format=%s", "main"]).trim()).toBe("main change");
  });

  it("BRIDZA_AI_MERGE=0 skips the agent entirely and hands the conflict straight to the human", async () => {
    await bothSidesMove();
    const c = finalizeTask(root, "marketing", "task-506", { style: "squash" });
    stub(RESOLVES);                                            // would resolve — must never run
    process.env.BRIDZA_AI_MERGE = "0";
    try {
      const { end } = await fixWithAi(c);
      expect(end).toMatchObject({ ok: false, reason: "disabled" });
      expect(fs.readFileSync(path.join(root, "app.txt"), "utf8")).toContain("<<<<<<< HEAD");
    } finally { delete process.env.BRIDZA_AI_MERGE; }
  });

  // Found while driving the endpoint over real HTTP: the bridge resolves the
  // repo root through `git rev-parse --show-toplevel` (/private/var/… on macOS)
  // while a caller may hold the unresolved path (/var/…), so `dir` and `root`
  // can name the SAME checkout by different strings. Tearing the merge down used
  // to `rm -rf` whatever `git worktree remove` refused — which was the user's
  // entire repository.
  it("never deletes a real checkout when the conflict dir and the repo root spell the same path differently", async () => {
    await bothSidesMove();
    const c = finalizeTask(root, "marketing", "task-506", { style: "squash" });
    expect(c.dir).toBe(root);
    fs.writeFileSync(path.join(root, "app.txt"), "line1\nmerged by hand\nline3\n");
    git(root, ["add", "app.txt"]);
    // the same checkout reached through a symlinked PARENT — exactly how
    // /var/… and /private/var/… name one directory on macOS. path.resolve()
    // does not collapse it, so `dir !== root` even though it is the same repo.
    // …a symlinked PARENT, so the path itself is a real directory entry and an
    // rm -rf on it walks straight into the repo (the link is not what gets
    // unlinked). /var → /private/var is exactly this shape.
    const linkParent = path.join(tmp("bridza-link-"), "up");
    fs.symlinkSync(path.dirname(root), linkParent, "dir");
    const link = path.join(linkParent, path.basename(root));
    expect(fs.lstatSync(link).isSymbolicLink()).toBe(false);
    expect(path.resolve(link)).not.toBe(path.resolve(root));

    const f = finishConflict(root, { dir: link, pipeline: "marketing", task: "task-506", target: "main" });
    expect(f.ok).toBe(true);
    expect(fs.existsSync(path.join(root, ".git"))).toBe(true);                     // the repo is STILL THERE
    expect(fs.readdirSync(root).length).toBeGreaterThan(1);
    expect(git(root, ["show", "main:app.txt"]).trim()).toBe("line1\nmerged by hand\nline3");

    // and an abort it can't carry out as a worktree removal REFUSES instead of
    // deleting the checkout
    const ab = abortConflict(root, { dir: link });
    expect(ab.ok).toBe(false);
    expect(ab.error).toContain("not a disposable merge worktree");
    expect(fs.existsSync(path.join(root, ".git"))).toBe(true);
  });

  it("a merge already resolved by hand isn't handed to an agent at all", async () => {
    await bothSidesMove();
    const c = finalizeTask(root, "marketing", "task-506", { style: "squash" });
    fs.writeFileSync(path.join(root, "app.txt"), "line1\nmerged by hand\nline3\n");
    git(root, ["add", "app.txt"]);
    stub(RESOLVES);                                            // would overwrite the human's work

    const { end } = await fixWithAi(c);
    expect(end).toMatchObject({ ok: false, reason: "no-conflict" });
    expect(fs.readFileSync(path.join(root, "app.txt"), "utf8").trim()).toBe("line1\nmerged by hand\nline3");
  });
});


describe("retargetTask — change a task's flow/type after creation", () => {
  it("switching flow DISCARDS progress: drops stage commits, rewrites stages + empty tracking", async () => {
    stub(`echo brief > ${rel.stageOutputs("marketing", "task-506", "research")}/brief.md`);
    await run({});                                             // one 'research' stage commit
    const r = retargetTask(root, "marketing", "task-506", { flow: "feature", flowName: "Feature", stages: ["spec", "build"] });
    expect(r.ok).toBe(true);
    expect(r.removed).toBeGreaterThanOrEqual(1);              // research commit dropped
    expect(r.flow).toBe("feature");
    expect(r.stages).toEqual(["spec", "build"]);
    const W = taskWorktree(root, "marketing", "task-506");
    const meta = JSON.parse(git(W, ["show", "HEAD:" + rel.taskMeta("marketing", "task-506")]));
    expect(meta.flow).toBe("feature");
    expect(meta.stages).toEqual(["spec", "build"]);
    expect(meta.tracking).toEqual({});
  });
  it("session store: set/get/clear per (task, tool), and reopenStage resets it", async () => {
    setTaskSession(root, "marketing", "task-506", "claude", { id: "u1", model: "" });
    setTaskSession(root, "marketing", "task-506", "opencode", { id: "s1", model: "opus" });
    expect(getTaskSession(root, "marketing", "task-506", "claude")).toEqual({ id: "u1", model: "" });
    expect(getTaskSession(root, "marketing", "task-506", "opencode")).toEqual({ id: "s1", model: "opus" });
    clearTaskSessions(root, "marketing", "task-506");
    expect(getTaskSession(root, "marketing", "task-506", "claude")).toBe(null);
  });

  it("type-only change keeps stage commits and progress", async () => {
    stub(`echo x > ${rel.stageOutputs("marketing", "task-506", "research")}/o.md`);
    await run({});
    const r = retargetTask(root, "marketing", "task-506", { type: "bug" });
    expect(r.ok).toBe(true);
    expect(r.removed).toBe(0);
    expect(r.type).toBe("bug");
    const W = taskWorktree(root, "marketing", "task-506");
    const meta = JSON.parse(git(W, ["show", "HEAD:" + rel.taskMeta("marketing", "task-506")]));
    expect(meta.tracking.research).toBeTruthy();             // progress preserved
    expect(meta.type).toBe("bug");
  });
});

describe("target branch — where each task's work lands", () => {
  const gc = (msg) => {
    fs.writeFileSync(path.join(root, "commit.txt"), msg + "\n");
    execFileSync("git", ["add", "-A"], { cwd: root });
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-m", msg], { cwd: root });
  };
  const putMeta = (task, meta) => { const p = path.join(root, rel.taskMeta("marketing", task)); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, JSON.stringify({ v: 1, id: task, pipeline: "marketing", tracking: {}, ...meta })); };

  it("ensureTaskBranch forks the task branch from the stored target, not main", () => {
    gc("release work");
    git(root, ["branch", "release/1.x", "HEAD~1"]);           // release/1.x drifted one commit behind main
    putMeta("task-506", { target: "release/1.x" });
    expect(taskTarget(root, "marketing", "task-506")).toBe("release/1.x");
    const b = ensureTaskBranch(root, "marketing", "task-506");
    expect(b.ok).toBe(true);
    expect(git(root, ["rev-parse", b.branch]).trim()).toBe(git(root, ["rev-parse", "release/1.x"]).trim());
    expect(git(root, ["rev-parse", b.branch]).trim()).not.toBe(git(root, ["rev-parse", "main"]).trim());
    // a task with no stored target falls back to the repo default branch
    const def = ensureTaskBranch(root, "marketing", "task-1");
    expect(taskTarget(root, "marketing", "task-1")).toBe("main");
    expect(git(root, ["rev-parse", def.branch]).trim()).toBe(git(root, ["rev-parse", "main"]).trim());
    expect(listBranches(root)).toContain("release/1.x");
  });

  it("branchDiff reviews against the task's target branch, not main", async () => {
    gc("release work");
    git(root, ["branch", "release/1.x"]);
    fs.writeFileSync(path.join(root, "main2.txt"), "main only\n");    // main now has a commit the target lacks
    execFileSync("git", ["add", "-A"], { cwd: root });
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-m", "main-only change"], { cwd: root });
    putMeta("task-506", { target: "release/1.x" });
    const w = ensureTaskWorktree(root, "marketing", "task-506"); // worktree forks from release/1.x
    expect(w.ok).toBe(true);
    fs.writeFileSync(path.join(w.worktree, "feature.txt"), "the feature\n");
    git(w.worktree, ["add", "-A"]);
    git(w.worktree, ["-c", "user.name=bridza", "-c", "user.email=bridza@local", "commit", "-m", "feature"]);
    const d = branchDiff(root, "marketing", "task-506");
    expect(d.base).toBe("release/1.x");
    const paths = d.files.map((f) => f.path);
    expect(paths).toContain("feature.txt");
    expect(paths).not.toContain("main2.txt");                  // the target's own newer commits stay OUT of the review
  });

  it("retargetTask sets a target branch and rejects one that doesn't exist", () => {
    git(root, ["branch", "release/1.x"]);
    expect(retargetTask(root, "marketing", "task-506", { target: "nope" }).error).toMatch(/does not exist/);
    expect(retargetTask(root, "marketing", "task-506", { target: "??" }).ok).toBe(false);   // not a valid ref name at all
    const r = retargetTask(root, "marketing", "task-506", { target: "release/1.x" });
    expect(r.ok).toBe(true);
    expect(r.target).toBe("release/1.x");
    expect(r.removed).toBe(0);                                 // no flow change → no stage commits dropped
    const W = taskWorktree(root, "marketing", "task-506");
    const meta = JSON.parse(fs.readFileSync(path.join(W, rel.taskMeta("marketing", "task-506")), "utf8"));
    expect(meta.target).toBe("release/1.x");
    expect(retargetTask(root, "marketing", "task-506", { target: "main", flow: "feature", flowName: "Feature", stages: ["spec", "build"] }).target).toBe("main");
  });

  it("finalize merges into the task's target branch when no into is passed", () => {
    gc("release work");
    git(root, ["branch", "release/1.x"]);
    putMeta("task-506", { target: "release/1.x", title: "ship to release" });
    const w = ensureTaskWorktree(root, "marketing", "task-506");
    expect(w.ok).toBe(true);
    fs.writeFileSync(path.join(w.worktree, "feature.txt"), "the feature\n");
    git(w.worktree, ["add", "-A"]);
    git(w.worktree, ["-c", "user.name=bridza", "-c", "user.email=bridza@local", "commit", "-m", "the feature"]);
    const r = finalizeTask(root, "marketing", "task-506", { style: "squash" });
    expect(r.ok).toBe(true);
    expect(r.target).toBe("release/1.x");
    const subject = git(root, ["log", "-1", "--format=%s", "release/1.x"]).trim();
    expect(subject).toMatch(/^bridza: finalize marketing\/task-506 .*→ release\/1\.x$/);
    const has = (ref, f) => { try { git(root, ["show", ref + ":" + f]); return true; } catch (e) { return false; } };
    expect(has("release/1.x", "feature.txt")).toBe(true);
    expect(has("main", "feature.txt")).toBe(false);           // the feature did NOT land on main
    expect(git(root, ["rev-parse", "main"]).trim()).toBe(git(root, ["rev-parse", "release/1.x~1"]).trim()); // main untouched
  });
});

// Task archive state moved to the root .bridza/refs.json so it syncs between
// devices — its tests live in bridza-store.test.js ("task archive state").
