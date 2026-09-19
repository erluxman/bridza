// auto-advance-chain.test.js — the auto-advance CHAIN registry (server truth).
// automateTask registers one active chain per task before its first stage and
// removes it only when the chain ends (all done, failed, stopped). These tests
// drive the lifecycle with an INJECTED fake stage runner — no tool is ever
// spawned — asserting the registry and the project-state payload at each step.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { automateTask, listActiveChains, listActiveRuns, stopRuns, ensureTaskWorktree, git } from "../../../server/bridza-run.js";
import { createPipeline, createTask } from "../../../server/bridza-store.js";
import { handleApi } from "../../../server/bridge.js";
import { rel } from "../../../core/domain.js";

vi.setConfig({ testTimeout: 30000, hookTimeout: 30000 });

let root, wtBase;
const dirs = [];

function makeRepo() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "bridza-chain-"));
  dirs.push(d);
  execFileSync("git", ["init", "-b", "main"], { cwd: d });
  fs.writeFileSync(path.join(d, "README.md"), "seed\n");
  execFileSync("git", ["add", "-A"], { cwd: d });
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-m", "init"], { cwd: d });
  return d;
}

beforeEach(() => {
  root = makeRepo();
  wtBase = fs.mkdtempSync(path.join(os.tmpdir(), "bridza-chain-wt-"));
  dirs.push(wtBase);
  process.env.BRIDZA_WORKTREE_DIR = wtBase;
});
afterEach(() => {
  delete process.env.BRIDZA_WORKTREE_DIR;
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

const STAGES = ["spec", "build", "review"];
const bodies = () => STAGES.map((stage) => ({ pipeline: "dev", task: "t1", stage, tool: "opencode", prompt: "go", stageName: stage }));

function scaffold() {
  createPipeline(root, { id: "dev", label: "Dev", stages: STAGES.map((id) => ({ id, name: id })) });
  const t = createTask(root, { pipeline: "dev", id: "t1", title: "T1", stages: STAGES });
  expect(t.ok).toBe(true);
}

const done = { exit: 0, status: "done", sessionId: null, resultCommit: null, error: null };

describe("auto-advance chain registry (server truth)", () => {
  it("registers a running chain before the first stage, advances stage/index, and the state payload reports it — completion leaves no trace", async () => {
    scaffold();
    const events = [];
    const snapshots = [];
    let wire = null;
    const runner = async (r, s, emit) => {
      emit({ t: "out", d: "" });
      snapshots.push(listActiveChains()[0]);
      if (s.stage === "review") {
        // fetch the real /api/bridza/state payload WHILE the chain is live
        const req = { url: "/api/bridza/state?dir=" + encodeURIComponent(r), method: "GET" };
        let body = "";
        const res = { setHeader() {}, statusCode: 0, end(d) { body = d; } };
        await handleApi(req, res);
        wire = body ? JSON.parse(body) : null;
      }
      return done;
    };
    const r = await automateTask(root, { stages: bodies() }, (e) => events.push(e), runner);

    expect(r.ok).toBe(true);
    expect(r.results.map((x) => x.stage)).toEqual(STAGES);
    // the chain was live at the start of every stage, advancing each time
    expect(snapshots.map((c) => [c.stage, c.index])).toEqual([["spec", 0], ["build", 1], ["review", 2]]);
    expect(snapshots[0]).toMatchObject({ pipeline: "dev", task: "t1", count: 3, phase: "running" });
    expect(snapshots[0].startedAt).toBeTruthy();
    expect(snapshots[0].stoppedAt).toBeUndefined();
    // the project-state payload reports the chain alongside any running runs
    expect(wire.chains).toEqual([expect.objectContaining({ pipeline: "dev", task: "t1", stage: "review", index: 2, count: 3, phase: "running" })]);
    expect(wire.chains[0].startedAt).toBe(snapshots[2].startedAt);
    // a chain that completes every stage leaves no trace in the registry
    expect(listActiveChains()).toEqual([]);
    expect(listActiveRuns()).toEqual([]);
  });

  it("skips a stage the branch tip already marks done — no tool run, but the index still advances", async () => {
    scaffold();
    // mark 'spec' done at the branch tip WITHOUT spawning anything: write + commit
    // the task metadata in the worktree directly.
    const wt = ensureTaskWorktree(root, "dev", "t1");
    expect(wt.ok).toBe(true);
    const metaPath = path.join(wt.worktree, rel.taskMeta("dev", "t1"));
    const meta = JSON.parse(fs.readFileSync(metaPath, "utf8"));
    meta.tracking.spec = { status: "done", seconds: 0, runs: [{ tool: "opencode", prompt: "done before", startedAt: new Date().toISOString(), status: "done", exit: 0, finishedAt: new Date().toISOString() }] };
    fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2) + "\n");
    git(wt.worktree, ["add", "-A"]);
    git(wt.worktree, ["-c", "user.name=bridza", "-c", "user.email=bridza@local", "commit", "-m", "mark spec done"]);

    const events = [];
    const snapshots = [];
    const calls = [];
    const runner = async (r, s, emit) => {
      calls.push(s.stage);
      emit({ t: "out", d: "" });
      snapshots.push(listActiveChains()[0]);
      return done;
    };
    const r = await automateTask(root, { stages: bodies() }, (e) => events.push(e), runner);

    expect(r.ok).toBe(true);
    expect(r.results[0]).toMatchObject({ stage: "spec", status: "done", skipped: true });
    expect(events.filter((e) => e.t === "automate" && e.phase === "skip").map((e) => e.stage)).toEqual(["spec"]);
    expect(calls).toEqual(["build", "review"]);   // the tool never ran for skip-spec
    // skipping advanced the index just like a real run
    expect(snapshots.map((c) => [c.stage, c.index])).toEqual([["build", 1], ["review", 2]]);
    expect(listActiveChains()).toEqual([]);
  });

  it("a failed stage stops the chain: stopped phase + stoppedAt at the final end event, then removal, no later stage starts", async () => {
    scaffold();
    const events = [];
    let chainAtEnd = null;
    const runner = async (r, s, emit) => {
      emit({ t: "out", d: "" });
      if (s.stage === "build") return { exit: 1, status: "failed", error: "boom", sessionId: null, resultCommit: null };
      return done;
    };
    const r = await automateTask(root, { stages: bodies() }, (e) => {
      events.push(e);
      if (e.t === "end") chainAtEnd = listActiveChains();
    }, runner);

    expect(r.ok).toBe(false);
    expect(r.results.map((x) => [x.stage, x.status])).toEqual([["spec", "done"], ["build", "failed"]]);
    // the chain is still visible AT the final end event — stopped, pinned to the
    // failed stage — then the finally removes it
    expect(chainAtEnd).toEqual([expect.objectContaining({ pipeline: "dev", task: "t1", stage: "build", index: 1, count: 3, phase: "stopped", stoppedAt: "build" })]);
    expect(listActiveChains()).toEqual([]);
    expect(events.find((e) => e.t === "end")).toMatchObject({ stoppedAt: "build", exit: 1, error: "boom" });
    expect(events.some((e) => e.t === "automate" && e.phase === "stage" && e.stage === "review")).toBe(false);
  });

  it("stopRuns(pipeline, task) during a chain stops it AND its current stage: the stage records 'stopped' and no later stage starts", async () => {
    scaffold();
    const events = [];
    const calls = [];
    let chainAtEnd = null;
    const runner = async (r, s, emit) => {
      calls.push(s.stage);
      emit({ t: "out", d: "" });
      if (s.stage === "build") {
        stopRuns("dev", "t1");
        return { exit: 1, status: "stopped", error: "stopped by user", sessionId: null, resultCommit: null };
      }
      return done;
    };
    const r = await automateTask(root, { stages: bodies() }, (e) => {
      events.push(e);
      if (e.t === "end") chainAtEnd = listActiveChains();
    }, runner);

    expect(r.ok).toBe(false);
    expect(calls).toEqual(["spec", "build"]);                          // review never started
    expect(r.results.map((x) => [x.stage, x.status])).toEqual([["spec", "done"], ["build", "stopped"]]);
    expect(chainAtEnd).toEqual([expect.objectContaining({ phase: "stopped", stoppedAt: "build", stage: "build", index: 1 })]);
    expect(events.find((e) => e.t === "end")).toMatchObject({ stoppedAt: "build", error: "stopped by user" });
    expect(listActiveChains()).toEqual([]);
    expect(listActiveRuns()).toEqual([]);
  });

  it("stopRuns(pipeline, task, stage) keeps single-run semantics and leaves the chain untouched", async () => {
    scaffold();
    const calls = [];
    const runner = async (r, s, emit) => {
      calls.push(s.stage);
      emit({ t: "out", d: "" });
      if (s.stage === "build") stopRuns("dev", "t1", "build");
      return done;
    };
    const r = await automateTask(root, { stages: bodies() }, () => {}, runner);

    expect(r.ok).toBe(true);
    expect(calls).toEqual(STAGES);          // the 3-arg stop did NOT kill the chain
    expect(listActiveChains()).toEqual([]); // completed → no trace
  });
});