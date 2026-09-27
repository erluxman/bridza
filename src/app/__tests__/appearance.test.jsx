// @vitest-environment jsdom
// appearance.test.jsx — the look lives on <html data-look/data-surface/data-motion>:
// Cleaner by default, previewed live from Settings › Appearance, kept on Save,
// put back on Cancel.
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { SettingsModal } from "../features/settings.jsx";
import { getAppearance, applyAppearance, APPEARANCE_DEFAULTS } from "../lib/appearance.js";

function stubLocalStorage() {
  const m = new Map();
  const s = { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), clear: () => m.clear() };
  Object.defineProperty(globalThis, "localStorage", { value: s, configurable: true });
  try { Object.defineProperty(window, "localStorage", { value: s, configurable: true }); } catch (e) { /* jsdom owns it */ }
}

let host, closed;
const html = () => document.documentElement;
const mount = () => {
  closed = 0;
  host = document.createElement("div");
  document.body.appendChild(host);
  host.root = createRoot(host);
  act(() => host.root.render(<SettingsModal onClose={() => { closed++; }} />));
  const rail = [...host.querySelectorAll(".settings-cats button")].find((b) => b.textContent === "Appearance");
  act(() => rail.click());
};
const btn = (text) => [...host.querySelectorAll("button")].find((b) => b.textContent === text);
const surface = (label) => host.querySelector(`.surface-dot[aria-label="${label}"]`);

beforeEach(() => { stubLocalStorage(); applyAppearance(); });
afterEach(() => { if (host) { act(() => host.root.unmount()); host.remove(); host = null; } });

describe("appearance", () => {
  it("defaults to the Cleaner look on a violet surface with motion on", () => {
    expect(getAppearance()).toEqual(APPEARANCE_DEFAULTS);
    expect(html().dataset.look).toBe("cleaner");
    expect(html().dataset.surface).toBe("violet");
    expect(html().dataset.motion).toBe("on");
  });

  it("ignores a stored value it doesn't know", () => {
    localStorage.setItem("bridza.look", "neon");
    localStorage.setItem("bridza.surface", "plaid");
    expect(getAppearance()).toMatchObject({ look: "cleaner", surface: "violet" });
  });

  it("previews a change live and keeps it on Save", () => {
    mount();
    act(() => surface("Teal").click());
    expect(html().dataset.surface).toBe("teal");
    act(() => btn("Save").click());
    expect(closed).toBe(1);
    expect(getAppearance().surface).toBe("teal");
    expect(html().dataset.surface).toBe("teal");
  });

  it("puts the saved look back on Cancel", () => {
    mount();
    act(() => [...host.querySelectorAll(".look-pick")].find((b) => b.textContent.includes("Classic")).click());
    expect(html().dataset.look).toBe("classic");
    act(() => btn("Cancel").click());
    expect(html().dataset.look).toBe("cleaner");
    expect(getAppearance().look).toBe("cleaner");
  });

  it("locks the surface colours while Classic is picked", () => {
    mount();
    act(() => [...host.querySelectorAll(".look-pick")].find((b) => b.textContent.includes("Classic")).click());
    expect(surface("Teal").disabled).toBe(true);
  });
});
