// @vitest-environment jsdom
// Attachments on a card: hover + A opens the file picker for that task, the
// picked files go to the bridge, and the card shows a 📎 count.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { Board } from "../features/board.jsx";

const api = vi.hoisted(() => ({
  saveKanbanOrder: vi.fn(), setTaskArchived: vi.fn(), retargetTask: vi.fn(),
  createTag: vi.fn(), updateTag: vi.fn(), setTaskTags: vi.fn(), attachFiles: vi.fn(),
}));
vi.mock("../api/client.js", () => api);
vi.mock("../features/term.jsx", () => ({ TermDrawer: () => null }));

const task = (over = {}) => ({
  id: "t1", title: "ship it", ref: 1, branch: "bridza/eng/t1", flow: "feature",
  stages: ["build"], tracking: {}, progress: 0, tags: [], attachments: [], ...over,
});
const pipeline = (over = {}) => ({
  id: "eng", label: "Engineering", stages: [{ id: "build", name: "Build" }],
  flows: [], tags: {}, kanbanOrder: [], tasks: [task()], ...over,
});

let host, root, clicks;
beforeEach(() => {
  vi.clearAllMocks();
  clicks = vi.spyOn(HTMLInputElement.prototype, "click").mockImplementation(() => {});
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); clicks.mockRestore(); });

const onChange = vi.fn();
function mount(p) {
  act(() => root.render(<Board dir="/repo" pipeline={p} onOpen={() => {}} onNewTask={() => {}} onFlow={() => {}} onChange={onChange} flash={() => {}} />));
}
const card = () => host.querySelector(".kcard");
const picker = () => host.querySelector('input[type="file"]');
const press = (key, target = window) => act(() => { target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true })); });
const hoverCard = () => act(() => { card().dispatchEvent(new MouseEvent("mouseover", { bubbles: true, relatedTarget: document.body })); });

describe("board card attachments", () => {
  it("A opens the multi-file picker and hints it on hover", () => {
    mount(pipeline());
    hoverCard();
    expect(card().textContent).toContain("press L to tag · A to attach");
    press("A");
    expect(clicks).toHaveBeenCalledTimes(1);
    expect(picker().multiple).toBe(true);
    press("a");
    expect(clicks).toHaveBeenCalledTimes(2);
  });

  it("A does nothing while typing or on a finalized card", () => {
    mount(pipeline({ tasks: [task({ finalized: true })] }));
    hoverCard();
    press("a");
    expect(clicks).not.toHaveBeenCalled();

    act(() => root.unmount());
    root = createRoot(host);
    mount(pipeline());
    hoverCard();
    const inp = document.createElement("input");
    document.body.appendChild(inp);
    press("a", inp);
    inp.remove();
    expect(clicks).not.toHaveBeenCalled();
  });

  it("uploads the picked files for the hovered task; cancel sends nothing", async () => {
    api.attachFiles.mockResolvedValue({ ok: true, files: ["a.txt"] });
    mount(pipeline());
    hoverCard();
    press("a");
    const input = picker();
    Object.defineProperty(input, "files", { configurable: true, value: [] });
    await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });
    expect(api.attachFiles).not.toHaveBeenCalled();

    Object.defineProperty(input, "files", { configurable: true, value: [new File(["hi"], "a.txt")] });
    await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); await new Promise((r) => setTimeout(r, 20)); });
    expect(api.attachFiles).toHaveBeenCalledWith("/repo", { pipeline: "eng", task: "t1", files: [{ name: "a.txt", data: btoa("hi") }] });
    expect(onChange).toHaveBeenCalled();
  });

  it("shows 📎 <n> only when the task has attachments", () => {
    mount(pipeline());
    expect(card().textContent).not.toContain("📎");
    mount(pipeline({ tasks: [task({ attachments: ["a.png", "b.pdf"] })] }));
    expect(card().textContent).toContain("📎 2");
  });
});
