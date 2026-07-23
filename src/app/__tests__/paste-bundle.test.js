// The "Paste to agent" bundle — the self-contained block handed to an AI agent
// with the bridza skill. Must carry the share id, title/description, base branch,
// and every stage's verbatim system prompt + gate (see paste-format.md).
import { describe, it, expect } from "vitest";
import { pasteBundle, shareId } from "../lib/format.js";

const PIPELINE = {
  id: "engineering",
  label: "Engineering",
  flows: [{
    id: "bugfix",
    name: "Bug fix",
    stages: [
      { id: "repro", name: "Reproduce", systemPrompt: "Reproduce the bug.", gate: "bug reproduced", outputs: [{ name: "repro.md" }] },
      { id: "fix", name: "Fix", systemPrompt: "Fix the root cause.", gate: "bug gone, tests pass" },
    ],
  }],
};

const TASK = {
  id: "login-crash", pipeline: "engineering", ref: 12, title: "Login crashes",
  description: "Tapping login on an empty form crashes.", type: "bug",
  flow: "bugfix", base: "main", branch: "bridza/engineering/login-crash",
  stages: ["repro", "fix"],
};

describe("pasteBundle", () => {
  it("builds a shareable id", () => {
    expect(shareId(TASK)).toBe("#12 · engineering/login-crash");
  });

  it("carries header, description, base and verbatim stage prompts + gates", () => {
    const b = pasteBundle(PIPELINE, TASK);
    expect(b).toContain("# Bridza ticket #12 · engineering/login-crash");
    expect(b).toContain('Use the "bridza" skill to solve this ticket.');
    expect(b).toContain("Title: Login crashes");
    expect(b).toContain("PR target (base): main");
    expect(b).toContain("Tapping login on an empty form crashes.");
    // stages in order, verbatim prompt + gate
    expect(b).toContain("### 1. Reproduce (repro)  [gate: bug reproduced]");
    expect(b).toContain("Reproduce the bug.");
    expect(b).toContain("Outputs: repro.md");
    expect(b).toContain("### 2. Fix (fix)  [gate: bug gone, tests pass]");
    expect(b.indexOf("Reproduce")).toBeLessThan(b.indexOf("### 2. Fix"));
  });

  it("falls back to context when no description, and main when no base", () => {
    const b = pasteBundle(PIPELINE, { ...TASK, description: "", context: "from context.md", base: "" });
    expect(b).toContain("from context.md");
    expect(b).toContain("PR target (base): main");
  });
});
