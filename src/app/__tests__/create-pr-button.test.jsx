// @vitest-environment jsdom
// The Create PR button in the task toolbar: it opens GitHub's pre-filled
// compare view in the real browser, and it REFUSES (disabled + a tooltip that
// says why) when there's no GitHub origin or the task is already finalized —
// never a bogus URL.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { TaskDetail } from "../features/task.jsx";
import { __resetLogs } from "../lib/autolog.js";

const api = vi.hoisted(() => ({
  getPlan: vi.fn(), getTimeline: vi.fn(), getContext: vi.fn(), fetchTime: vi.fn(),
  getBlast: vi.fn(), getModels: vi.fn(), getBranches: vi.fn(), automate: vi.fn(),
  runStage: vi.fn(), stopRun: vi.fn(), saveTime: vi.fn(), finalize: vi.fn(), openEditor: vi.fn(),
  createPR: vi.fn(),
}));
vi.mock("../api/client.js", () => api);
vi.mock("../features/term.jsx", () => ({ TermDrawer: () => null }));
vi.mock("../features/diff.jsx", () => ({ DiffView: () => null, FileModal: () => null }));

function stubLocalStorage() {
  const m = new Map();
  const s = { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), clear: () => m.clear() };
  Object.defineProperty(globalThis, "localStorage", { value: s, configurable: true });
  try { Object.defineProperty(window, "localStorage", { value: s, configurable: true }); } catch (e) {}
}

const pipeline = { id: "engineering", label: "Engineering", flows: [], stages: [{ id: "build", name: "Build", tool: "opencode", hint: "", systemPrompt: "", outputs: [], shell: [], gate: "Output reviewed", auto: true }] };
const task = { id: "task-506", title: "Staging floor", flow: "", stages: ["build"], tracking: {}, branch: "bridza/engineering/task-506", target: "main", status: "open" };
const noop = () => {};
const baseProps = {
  dir: "/repo", proj: { pipelines: [], github: "https://github.com/erluxman/bridza" }, pipeline, task,
  tools: [{ id: "opencode", label: "opencode", available: true }],
  runningStages: new Set(), flash: noop, onBack: noop, onChange: noop, onOpenTask: noop, onExpandSide: noop, collapsed: false,
};

let host, opened;
function mount(props = {}) {
  host = document.createElement("div");
  document.body.appendChild(host);
  host.root = createRoot(host);
  act(() => host.root.render(<TaskDetail {...baseProps} {...props} />));
}
const prButton = () => [...host.querySelectorAll(".topbar .btn")].find((b) => b.textContent === "Create PR");

beforeEach(() => {
  stubLocalStorage();
  Object.values(api).forEach((f) => f.mockClear());
  api.getPlan.mockResolvedValue({ plan: { deps: {}, milestones: [], pos: {}, links: {} } });
  api.getTimeline.mockResolvedValue({ commits: [] });
  api.getContext.mockResolvedValue({ text: "# Staging floor" });
  api.fetchTime.mockResolvedValue({ time: {} });
  api.getBlast.mockResolvedValue({ ok: true, seeds: [], impacted: [], edges: [] });
  api.getModels.mockResolvedValue({ models: [] });
  api.getBranches.mockResolvedValue({ branches: [] });
  opened = [];
  window.open = (...args) => { opened.push(args); return null; };
});

afterEach(() => {
  if (host) { act(() => host.root.unmount()); host.remove(); host = null; }
  __resetLogs();
});

describe("Create PR button", () => {
  it("opens the compare URL the bridge hands back", async () => {
    const url = "https://github.com/erluxman/bridza/compare/main...bridza/engineering/task-506?expand=1";
    api.createPR.mockResolvedValue({ ok: true, url, compare: url });
    mount();
    const btn = prButton();
    expect(btn.disabled).toBe(false);
    await act(async () => { btn.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
    expect(api.createPR).toHaveBeenCalledWith("/repo", { pipeline: "engineering", task: "task-506", target: "main" });
    expect(opened).toEqual([[url, "_blank"]]);
  });

  it("is disabled, and says why, when the repo has no GitHub origin", () => {
    mount({ proj: { pipelines: [], github: null } });
    expect(prButton().disabled).toBe(true);
    expect(prButton().title).toMatch(/no GitHub origin/);
  });

  it("is disabled, and says why, once the task is finalized", () => {
    mount({ task: { ...task, finalized: true } });
    expect(prButton().disabled).toBe(true);
    expect(prButton().title).toMatch(/finalized/);
  });

  it("opens nothing when the bridge refuses", async () => {
    api.createPR.mockResolvedValue({ ok: false, error: "no GitHub remote found — add a GitHub origin first" });
    mount();
    await act(async () => { prButton().dispatchEvent(new MouseEvent("click", { bubbles: true })); });
    expect(opened).toEqual([]);
  });
});
