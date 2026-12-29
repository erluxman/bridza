// task-record.test.js — the lean task record (task.json v2): patch-only
// events, enforced key order, replay verification, and the v1 bridge the app
// reads through until the code migration lands.
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { diff, apply, newRecord, appendEvent, verifyReplay, serialize, orderKeys, KEY_ORDER, toV1Meta, fromV1, renderSummary } from "../../../core/task-record.js";
import { createTask, readTaskMeta, readTaskRecord, writeTaskRecord } from "../../../server/bridza-store.js";
import { rel } from "../../../core/domain.js";

const base = () => newRecord({ title: "Tags on cards", ref: 104, intent: "Add tags.", id: "tags", pipeline: "eng", flow: "feature", stages: ["spec", "build"], branch: "bridza/eng/tags" });

describe("diff / apply", () => {
  it("round-trips nested objects and replaces arrays whole", () => {
    const a = { x: 1, o: { k: "a", gone: true }, arr: [1, 2] };
    const b = { x: 1, o: { k: "b", added: 2 }, arr: [1, 2, 3] };
    const ops = diff(a, b);
    expect(ops).toEqual([
      { op: "remove", path: "/o/gone" }, { op: "replace", path: "/o/k", value: "b" }, { op: "add", path: "/o/added", value: 2 },
      { op: "replace", path: "/arr", value: [1, 2, 3] },
    ]);
    expect(apply(a, ops)).toEqual(b);
    expect(diff(b, b)).toEqual([]);
  });
});

describe("record", () => {
  it("reads brief-first: key order is enforced on every write", () => {
    const rec = base();
    expect(Object.keys(rec)).toEqual(KEY_ORDER);
    const shuffled = orderKeys({ timeline: rec.timeline, config: rec.config, zzz: 1, title: rec.title, ref: 104, intent: "", summary: "", status: rec.status });
    expect(Object.keys(shuffled)).toEqual([...KEY_ORDER, "zzz"]);   // unknown keys survive, after the known ones
    expect(Object.keys(JSON.parse(serialize(rec)))).toEqual(KEY_ORDER);
  });

  it("an event's patch carries only the fields that action changed", () => {
    let rec = base();
    rec = appendEvent(rec, { at: "2026-09-20T15:31:10Z", actor: { kind: "human", user: "me" }, action: "stage.picked", stage: "spec" }, (d) => { d.config.routing.spec = { tool: "claude", model: "" }; });
    const e = rec.timeline.events[0];
    expect(e.id).toBe(1);
    expect(e.patch).toEqual([{ op: "add", path: "/config/routing/spec", value: { tool: "claude", model: "" } }]);
    rec = appendEvent(rec, { at: "2026-09-20T15:31:17Z", actor: { kind: "human", user: "me" }, action: "run.started", stage: "spec", tool: "claude", prompt: "Task: tags" });
    expect(rec.timeline.events[1].patch).toEqual([{ op: "replace", path: "/status/stages", value: "0/2 · spec 🔄 · build ⏳" }]);
    rec = appendEvent(rec, { at: "2026-09-20T15:33:24Z", actor: { kind: "agent", tool: "claude" }, action: "run.finished", stage: "spec", exit: 0, seconds: 128, outputs: [{ name: "spec.md", kind: "text", content: "# spec" }] });
    const paths = rec.timeline.events[2].patch.map((o) => o.path).sort();
    expect(paths).toEqual(["/status/stages", "/status/time", "/summary"]);
    expect(rec.status.stages).toBe("1/2 · spec ✅ · build ⏳");
    expect(rec.status.time).toBe("2m 8s");
    // top-level brief mirrors final
    expect(rec.summary).toBe(rec.timeline.final.summary);
    expect(rec.summary).toContain("- spec: spec.md (claude, 2m 8s)");
    expect(rec.summary).toMatch(/Status: 1\/2 stages · in-progress\n\nBridza-Task: #104$/);
  });

  it("a no-op action still records an event, with an empty patch", () => {
    const rec = appendEvent(base(), { at: "2026-09-20T15:31:10Z", actor: { kind: "system" }, action: "target.synced" });
    expect(rec.timeline.events[0].patch).toEqual([]);
  });

  it("replays initial + patches to final, and refuses to serialize when tampered", () => {
    let rec = base();
    rec = appendEvent(rec, { at: "2026-09-20T15:31:10Z", actor: { kind: "human" }, action: "field.edited", field: "title" }, (d) => { d.title = "Tags on board cards"; });
    rec = appendEvent(rec, { at: "2026-09-20T15:40:00Z", actor: { kind: "human" }, action: "task.finalized" }, (d) => { d.status.state = "done"; d.status.finalized = true; });
    expect(verifyReplay(rec)).toBe(true);
    expect(rec.timeline.initial.title).toBe("Tags on cards");
    expect(rec.timeline.final.title).toBe("Tags on board cards");
    const bad = structuredClone(rec); bad.timeline.final.title = "hand-edited";
    expect(verifyReplay(bad)).toBe(false);
    expect(() => serialize(bad)).toThrow(/does not replay/);
  });

  it("summary is the commit body: lead, done-so-far, status, trailer", () => {
    const rec = base();
    expect(renderSummary(rec.timeline.final, [], null)).toBe("Tags on cards\n\nDone so far\n- nothing yet\n\nStatus: 0/2 stages · in-progress\n\nBridza-Task: #104");
    expect(renderSummary(rec.timeline.final, [], "Adds a per-card tag picker.")).toMatch(/^Adds a per-card tag picker\.\n/);
  });
});

describe("v1 bridge", () => {
  it("toV1Meta projects events back onto stages/routing/tracking the app reads today", () => {
    let rec = base();
    rec = appendEvent(rec, { at: "2026-09-20T15:31:17Z", actor: { kind: "human" }, action: "run.started", stage: "spec", tool: "claude", prompt: "p1", sessionId: "s1" });
    rec = appendEvent(rec, { at: "2026-09-20T15:33:24Z", actor: { kind: "agent", tool: "claude" }, action: "run.finished", stage: "spec", exit: 0, seconds: 128, commit: "abc1234", files: [{ path: "a.js", status: "M" }], outputs: [{ name: "spec.md", path: "spec.md" }] });
    rec = appendEvent(rec, { at: "2026-09-20T15:34:00Z", actor: { kind: "human" }, action: "run.started", stage: "build", tool: "opencode", prompt: "p2" });
    const m = toV1Meta(rec);
    expect(m._v2).toBe(true);
    expect([m.id, m.pipeline, m.title, m.ref, m.flow, m.branch, m.stages]).toEqual(["tags", "eng", "Tags on cards", 104, "feature", "bridza/eng/tags", ["spec", "build"]]);
    expect(m.tracking.spec).toMatchObject({ status: "done", seconds: 128 });
    expect(m.tracking.spec.runs).toEqual([{ tool: "claude", model: null, prompt: "p1", startedAt: "2026-09-20T15:31:17Z", status: "done", sessionId: "s1", finishedAt: "2026-09-20T15:33:24Z", exit: 0, files: ["a.js", "spec.md"], commit: "abc1234" }]);
    expect(m.tracking.build).toMatchObject({ status: "running" });
    expect(m.tracking.build.runs[0]).toMatchObject({ tool: "opencode", prompt: "p2", status: "running" });
  });

  it("fromV1 lifts metadata.json runs into events and replays", () => {
    const meta = { v: 1, id: "t", pipeline: "eng", title: "T", ref: 7, flow: "bugfix", branch: "bridza/eng/t", stages: ["repro", "fix"], finalized: true,
      tracking: { repro: { status: "done", seconds: 30, runs: [{ tool: "claude", prompt: "go", startedAt: "2026-09-20T10:00:00Z", finishedAt: "2026-09-20T10:00:30Z", status: "done", exit: 0, files: ["repro.md"] }] },
                  fix: { status: "failed", seconds: 5, runs: [{ tool: "claude", prompt: "fix", startedAt: "2026-09-20T10:01:00Z", finishedAt: "2026-09-20T10:01:05Z", status: "failed", exit: 1 }] } } };
    const rec = fromV1(meta, "# T\n\nwhy");
    expect(rec.intent).toBe("# T\n\nwhy");
    expect(rec.timeline.events.map((e) => e.action)).toEqual(["run.started", "run.finished", "run.started", "run.failed", "migrated.from-v1"]);
    expect(rec.status).toMatchObject({ state: "done", finalized: true, stages: "1/2 · repro ✅ · fix ❌", time: "35s" });
    expect(verifyReplay(rec)).toBe(true);
    expect(toV1Meta(rec).tracking.fix.status).toBe("failed");
  });
});

describe("store dual-read", () => {
  let root; const dirs = [];
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "bridza-rec-")); dirs.push(root);
    execFileSync("git", ["init", "-b", "main"], { cwd: root });
    fs.writeFileSync(path.join(root, "README.md"), "seed\n");
    execFileSync("git", ["add", "-A"], { cwd: root });
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-m", "init"], { cwd: root });
  });
  afterEach(() => { for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });

  it("prefers task.json over metadata.json and projects it for the app; v1-only tasks are untouched", () => {
    fs.mkdirSync(path.join(root, rel.pipeline("eng"), ".metadata"), { recursive: true });
    fs.writeFileSync(path.join(root, rel.pipelineMeta("eng")), JSON.stringify({ v: 1, id: "eng", stages: [{ id: "spec" }, { id: "build" }] }));
    createTask(root, { pipeline: "eng", id: "tags", title: "v1 title" });
    expect(readTaskRecord(root, "eng", "tags")).toBeNull();
    expect(readTaskMeta(root, "eng", "tags")).toMatchObject({ title: "v1 title" });
    expect(readTaskMeta(root, "eng", "tags")._v2).toBeUndefined();

    let rec = newRecord({ title: "v2 title", ref: 1, id: "tags", pipeline: "eng", stages: ["spec", "build"], branch: "bridza/eng/tags" });
    rec = appendEvent(rec, { at: "2026-09-20T15:31:17Z", actor: { kind: "human" }, action: "run.started", stage: "spec", tool: "claude", prompt: "p" });
    const w = writeTaskRecord(root, "eng", "tags", rec);
    expect(w.ok).toBe(true);
    expect(Object.keys(JSON.parse(fs.readFileSync(path.join(root, w.path), "utf8")))).toEqual(KEY_ORDER);
    const m = readTaskMeta(root, "eng", "tags");
    expect(m).toMatchObject({ _v2: true, title: "v2 title", stages: ["spec", "build"] });
    expect(m.tracking.spec.status).toBe("running");

    const bad = structuredClone(rec); bad.timeline.final.title = "tampered";
    expect(writeTaskRecord(root, "eng", "tags", bad)).toMatchObject({ ok: false, error: expect.stringMatching(/replay/) });
  });
});
