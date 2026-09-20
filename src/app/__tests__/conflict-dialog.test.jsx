// @vitest-environment jsdom
// #49 — the conflict dialog. A merge git couldn't do is offered to an AGENT as a
// fourth option next to the three human ones; pressing it streams the agent's
// work into the dialog while it runs, and the "merged" state only appears once
// the merge is actually committed on the target branch.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { TaskDetail } from "../features/task.jsx";
import { __resetLogs } from "../lib/autolog.js";

const api = vi.hoisted(() => ({
  getPlan: vi.fn(), getTimeline: vi.fn(), getContext: vi.fn(), fetchTime: vi.fn(),
  getBlast: vi.fn(), getModels: vi.fn(), getBranches: vi.fn(), automate: vi.fn(),
  runStage: vi.fn(), stopRun: vi.fn(), saveTime: vi.fn(), finalize: vi.fn(), openEditor: vi.fn(),
  aiResolveConflict: vi.fn(), openConflict: vi.fn(), finishConflict: vi.fn(), abortConflict: vi.fn(),
}));
vi.mock("../api/client.js", () => api);
vi.mock("../features/term.jsx", () => ({ TermDrawer: () => null }));
vi.mock("../features/diff.jsx", () => ({ DiffView: () => null, FileModal: () => null }));
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

function stubLocalStorage() {
  const m = new Map();
  const s = { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), clear: () => m.clear() };
  Object.defineProperty(globalThis, "localStorage", { value: s, configurable: true });
  try { Object.defineProperty(window, "localStorage", { value: s, configurable: true }); } catch (e) { /* jsdom already has one */ }
}

const pipeline = { id: "eng", label: "Engineering", flows: [], stages: [{ id: "build", name: "Build", tool: "opencode", hint: "", systemPrompt: "", outputs: [], shell: [], gate: "Output reviewed", auto: true }] };
const task = { id: "t506", title: "Staging floor", flow: "", stages: ["build"], tracking: {}, branch: "feat/t506", status: "open" };
const flash = vi.fn();
const onChange = vi.fn();
const baseProps = { dir: "/repo", proj: { pipelines: [] }, pipeline, task, tools: [{ id: "opencode", label: "opencode", available: true }], runningStages: new Set(), flash, onBack: () => { }, onChange, onOpenTask: () => { }, onExpandSide: () => { }, collapsed: false };

const CONFLICT = { ok: false, conflict: true, target: "main", style: "squash", files: ["app.txt", "README.md"], dir: "/repo", message: "bridza: finalize eng/t506 → main", detached: false };

let host;
const click = async (el) => { await act(async () => { el.dispatchEvent(new MouseEvent("click", { bubbles: true })); }); };
const btn = (label) => [...host.querySelectorAll(".diffwin .btn")].find((b) => b.textContent.includes(label));
const buttons = () => [...host.querySelectorAll(".diffwin .btn")].map((b) => b.textContent.trim());
const dialogText = () => host.querySelector(".diffwin").textContent;
const term = () => host.querySelector(".diffwin .term");

// open a task, press Finalize, get the conflict dialog back
async function openConflictDialog(conflict = CONFLICT) {
  api.finalize.mockResolvedValue(conflict);
  host = document.createElement("div");
  document.body.appendChild(host);
  host.root = createRoot(host);
  act(() => host.root.render(<TaskDetail {...baseProps} />));
  await vi.waitFor(() => expect(api.getContext).toHaveBeenCalled());
  await click([...host.querySelectorAll(".topbar .btn")].find((b) => b.textContent.startsWith("Finalize")));
  await vi.waitFor(() => expect(host.querySelector(".diffwin")).toBeTruthy());
}

beforeEach(() => {
  stubLocalStorage();
  Object.values(api).forEach((f) => f.mockReset());
  api.getPlan.mockResolvedValue({ plan: { deps: {}, milestones: [], pos: {}, links: {} } });
  api.getTimeline.mockResolvedValue({ commits: [] });
  api.getContext.mockResolvedValue({ text: "# Staging floor\n\nBuild it." });
  api.fetchTime.mockResolvedValue({ time: {} });
  api.getBlast.mockResolvedValue({ ok: true, seeds: [], impacted: [], edges: [] });
  api.getModels.mockResolvedValue({ models: [] });
  api.getBranches.mockResolvedValue({ branches: [] });
  flash.mockClear(); onChange.mockClear();
});
afterEach(() => {
  if (host) { act(() => host.root.unmount()); host.remove(); host = null; }
  __resetLogs();
});

describe("conflict dialog — Fix with AI", () => {
  it("offers the agent as a FOURTH option beside the three human ones", async () => {
    await openConflictDialog();
    expect(buttons()).toEqual(["✕", "✨ Fix with AI", "⧉ Resolve in VS Code", "✓ Finish merge", "Abort merge"]);
    expect(dialogText()).toContain("2 files conflict on main");
    expect(btn("Fix with AI").disabled).toBe(false);
    expect(api.aiResolveConflict).not.toHaveBeenCalled();     // offered, never automatic
  });

  it("streams the agent's progress while it works, and only shows MERGED once the merge is committed", async () => {
    let emit, settle;
    api.aiResolveConflict.mockImplementation((_dir, _body, onEvent) => { emit = onEvent; return new Promise((r) => { settle = r; }); });
    await openConflictDialog();
    await click(btn("Fix with AI"));

    // running: the human options are gone, Stop is the only way out, and the
    // body of the dialog is the agent's live output
    expect(buttons()).toEqual(["✕", "■ Stop the agent"]);
    expect(host.querySelector(".diff-hd").textContent).toContain("RESOLVING");
    expect(api.aiResolveConflict).toHaveBeenCalledWith("/repo",
      { dir: "/repo", pipeline: "eng", task: "t506", target: "main", message: "bridza: finalize eng/t506 → main" },
      expect.any(Function), expect.any(AbortSignal));

    await act(async () => { emit({ t: "cmd", cmd: "opencode run …" }); emit({ t: "out", d: "reading both sides…\n" }); });
    expect(term().textContent).toContain("$ opencode run …");
    expect(term().textContent).toContain("reading both sides…");
    expect(dialogText()).not.toContain("MERGED");             // not done until the merge is committed

    await act(async () => { emit({ t: "out", d: "writing app.txt\n" }); });
    expect(term().textContent).toContain("writing app.txt");  // …still streaming, incrementally

    await act(async () => { settle({ t: "end", ok: true, tool: "opencode", files: ["app.txt", "README.md"], target: "main", head: "abc1234def" }); });
    expect(host.querySelector(".diff-hd").textContent).toContain("MERGED");
    expect(dialogText()).toContain("opencode");
    expect(dialogText()).toContain("resolved 2 conflicted files");
    expect(dialogText()).toContain("abc1234");
    expect(buttons()).toEqual(["✕", "Done"]);                 // nothing left to decide
    expect(term().textContent).toContain("writing app.txt");  // the log stays readable
    expect(onChange).toHaveBeenCalled();                      // the board is refreshed

    await click(btn("Done"));
    expect(host.querySelector(".diffwin")).toBe(null);
  });

  it("hands the merge back with every human option when the agent can't finish it", async () => {
    api.aiResolveConflict.mockImplementation((_d, _b, onEvent) => {
      onEvent({ t: "out", d: "app.txt: the two sides contradict — leaving it\n" });
      return Promise.resolve({ t: "end", ok: false, reason: "unresolved", tool: "opencode", files: ["app.txt"] });
    });
    await openConflictDialog();
    await click(btn("Fix with AI"));

    expect(dialogText()).toContain("couldn't work all of it out");
    expect(buttons()).toEqual(["✕", "✨ Try AI again", "⧉ Resolve in VS Code", "✓ Finish merge", "Abort merge"]);
    expect(term().textContent).toContain("the two sides contradict");   // what it did is still on screen
    // the human paths still work, unchanged
    api.finishConflict.mockResolvedValue({ ok: true, target: "main" });
    await click(btn("Finish merge"));
    expect(api.finishConflict).toHaveBeenCalledWith("/repo", { dir: "/repo", pipeline: "eng", task: "t506", target: "main", message: "bridza: finalize eng/t506 → main" });
  });

  it("Stop kills the agent mid-merge and leaves the conflict on the table", async () => {
    let signal;
    api.aiResolveConflict.mockImplementation((_d, _b, _e, s) => { signal = s; return new Promise(() => { }); });
    await openConflictDialog();
    await click(btn("Fix with AI"));
    await click(btn("Stop the agent"));

    expect(signal.aborted).toBe(true);                        // the fetch is aborted → the bridge kills the agent
    expect(dialogText()).toContain("You stopped the agent");
    expect(buttons()).toEqual(["✕", "✨ Try AI again", "⧉ Resolve in VS Code", "✓ Finish merge", "Abort merge"]);
  });

  it("never offers the agent a paused rebase (a detached HEAD it can't commit onto)", async () => {
    await openConflictDialog({ ...CONFLICT, detached: true });
    expect(btn("Fix with AI").disabled).toBe(true);
    expect(btn("Resolve in VS Code").disabled).toBe(false);
  });

  it("closing mid-run aborts the agent instead of leaving it writing into the merge", async () => {
    let signal;
    api.aiResolveConflict.mockImplementation((_d, _b, _e, s) => { signal = s; return new Promise(() => { }); });
    await openConflictDialog();
    await click(btn("Fix with AI"));
    await click(host.querySelector(".diffwin .btn.ghost"));   // ✕
    expect(signal.aborted).toBe(true);
    expect(host.querySelector(".diffwin")).toBe(null);
  });
});
