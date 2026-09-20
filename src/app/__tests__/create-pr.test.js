// create-pr.test.js — the Create PR compose link. `which gh` is stubbed to
// "not installed" for this whole file so the BROWSER path (this feature) is
// what runs: a real `gh pr create` must never fire from a test.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

vi.mock("node:child_process", async (importOriginal) => {
  const real = await importOriginal();
  return {
    ...real,
    execFileSync: (bin, args, opts) => {
      if (bin === "which" && args && args[0] === "gh") throw new Error("gh: not found");
      return real.execFileSync(bin, args, opts);
    },
  };
});

const { execFileSync } = await import("node:child_process");
const { githubRepoUrl, repoGithubUrl, createPR, ensureTaskBranch, taskBranchName } = await import("../../../server/bridza-run.js");

vi.setConfig({ testTimeout: 30000, hookTimeout: 30000 });

const dirs = [];
function makeRepo(origin) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "bridza-pr-"));
  dirs.push(d);
  execFileSync("git", ["init", "-b", "main"], { cwd: d });
  fs.writeFileSync(path.join(d, "README.md"), "seed\n");
  execFileSync("git", ["add", "-A"], { cwd: d });
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-m", "init"], { cwd: d });
  if (origin) execFileSync("git", ["remote", "add", "origin", origin], { cwd: d });
  return d;
}

let wtBase;
beforeEach(() => { wtBase = fs.mkdtempSync(path.join(os.tmpdir(), "bridza-wt-")); dirs.push(wtBase); process.env.BRIDZA_WORKTREE_DIR = wtBase; });
afterEach(() => {
  delete process.env.BRIDZA_WORKTREE_DIR;
  while (dirs.length) { try { fs.rmSync(dirs.pop(), { recursive: true, force: true }); } catch (e) { /* gone */ } }
});

describe("githubRepoUrl", () => {
  it("parses both forms git hands out", () => {
    expect(githubRepoUrl("https://github.com/erluxman/bridza.git")).toBe("https://github.com/erluxman/bridza");
    expect(githubRepoUrl("https://github.com/erluxman/bridza")).toBe("https://github.com/erluxman/bridza");
    expect(githubRepoUrl("git@github.com:erluxman/bridza.git")).toBe("https://github.com/erluxman/bridza");
    expect(githubRepoUrl("git@github.com:erluxman/bridza")).toBe("https://github.com/erluxman/bridza");
    expect(githubRepoUrl("ssh://git@github.com/erluxman/bridza.git")).toBe("https://github.com/erluxman/bridza");
    expect(githubRepoUrl("https://github.com/erluxman/bridza.git\n")).toBe("https://github.com/erluxman/bridza");
  });
  it("keeps dots inside the repo name", () => {
    expect(githubRepoUrl("git@github.com:erluxman/erluxman.com.git")).toBe("https://github.com/erluxman/erluxman.com");
  });
  it("is null for anything that isn't GitHub", () => {
    expect(githubRepoUrl("git@gitlab.com:o/r.git")).toBe(null);
    expect(githubRepoUrl("https://bitbucket.org/o/r.git")).toBe(null);
    expect(githubRepoUrl("/srv/git/bare.git")).toBe(null);
    expect(githubRepoUrl("https://github.com/erluxman")).toBe(null);   // no repo half
    expect(githubRepoUrl("")).toBe(null);
    expect(githubRepoUrl(null)).toBe(null);
  });
});

describe("repoGithubUrl", () => {
  it("reads origin, in either form", () => {
    expect(repoGithubUrl(makeRepo("https://github.com/o/r.git"))).toBe("https://github.com/o/r");
    expect(repoGithubUrl(makeRepo("git@github.com:o/r.git"))).toBe("https://github.com/o/r");
  });
  it("is null with no origin and for a non-GitHub origin", () => {
    expect(repoGithubUrl(makeRepo(null))).toBe(null);
    expect(repoGithubUrl(makeRepo("git@gitlab.com:o/r.git"))).toBe(null);
  });
});

describe("createPR without gh — the browser compose link", () => {
  it("returns the pre-filled compare URL for the task's branch pair", () => {
    const root = makeRepo("git@github.com:erluxman/bridza.git");
    expect(ensureTaskBranch(root, "engineering", "task-506").ok).toBe(true);
    const branch = taskBranchName("engineering", "task-506");
    const r = createPR(root, "engineering", "task-506", "main");
    expect(r.ok).toBe(true);
    expect(r.url).toBe(`https://github.com/erluxman/bridza/compare/main...${branch}?expand=1`);
    expect(r.compare).toBe(r.url);
  });
  it("uses the task's own target when none is passed", () => {
    const root = makeRepo("https://github.com/o/r.git");
    execFileSync("git", ["branch", "release/1.x"], { cwd: root });
    expect(ensureTaskBranch(root, "engineering", "task-506").ok).toBe(true);
    expect(createPR(root, "engineering", "task-506").url).toContain("/compare/main...");
  });
  it("refuses instead of building a bogus URL", () => {
    const noOrigin = makeRepo(null);
    ensureTaskBranch(noOrigin, "engineering", "task-506");
    expect(createPR(noOrigin, "engineering", "task-506", "main")).toMatchObject({ ok: false });
    expect(createPR(noOrigin, "engineering", "task-506", "main").error).toMatch(/GitHub/);

    const gitlab = makeRepo("git@gitlab.com:o/r.git");
    ensureTaskBranch(gitlab, "engineering", "task-506");
    expect(createPR(gitlab, "engineering", "task-506", "main").ok).toBe(false);

    const noBranch = makeRepo("git@github.com:o/r.git");
    expect(createPR(noBranch, "engineering", "task-506", "main").error).toMatch(/branch does not exist/);
  });
});
