// bridza-run.js — node-side core of real stage execution: the Bridza git model
// (one branch + one worktree per task), the prompt→result commit timeline, CLI
// tool resolution, the stage runner, and task finalize/merge. Extracted from
// the HTTP bridge so vitest can exercise the whole pipeline against temp repos
// with a stub tool (BRIDZA_TOOL_OVERRIDE).
//
// Worktrees live OUTSIDE the repo (a per-repo cache dir, overridable via
// BRIDZA_WORKTREE_DIR), optionally sparse-checked-out to the pipeline's
// workingDir, so many tasks run and build in parallel with full isolation and
// the user's working tree / HEAD are never touched.

import fs from "node:fs";
import path from "node:path";
import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { DATA_DIR, taskBranchName, rel, safeRef, taskDirName, parseTaskDir, CLI_TOOLS, STARTER_PIPELINES, pipelineFlows, gateSatisfied, CHAT_STAGE, CHAT_SYSTEM_PROMPT, isToolChatter } from "../core/domain.js";

export { DATA_DIR, taskBranchName, CHAT_STAGE };

const firstLine = (e) => String((e && e.message) || e).split("\n")[0];
const nowISO = () => new Date().toISOString();
// Kill a spawned tool and everything under it: the whole process group (the
// child is spawned detached = its own group), falling back to the child alone.
const killTree = (c) => {
  try { process.kill(-c.pid, "SIGTERM"); } catch (e) { try { c.kill("SIGTERM"); } catch (e2) { /* gone */ } }
};

// ── git plumbing ────────────────────────────────────────────────────────────

export function git(root, args, opts = {}) {
  // stdio pipe keeps expected failures (rev-parse probes) off the console.
  // timeout: every call here runs SYNCHRONOUSLY on the server's event loop —
  // one OS-level-hung git child would wedge every request, forever.
  return execFileSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 32 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"], timeout: 15000, ...opts });
}
export function isGitRepo(root) { try { git(root, ["rev-parse", "--git-dir"]); return true; } catch (e) { return false; } }
export function hasCommits(root) { try { git(root, ["rev-parse", "--verify", "HEAD"]); return true; } catch (e) { return false; } }
export function branchExists(root, name) {
  try { git(root, ["rev-parse", "--verify", "--quiet", "refs/heads/" + name]); return true; } catch (e) { return false; }
}
export function currentBranch(root) {
  try { return git(root, ["branch", "--show-current"]).trim(); } catch (e) { return ""; }
}
export function isClean(root) {
  try { return git(root, ["status", "--porcelain"]).trim() === ""; } catch (e) { return false; }
}
// Files with unmerged (conflicted) index entries — the mark of a merge that hit
// a conflict. Works for real merges (MERGE_HEAD present) and `--squash` merges
// (no MERGE_HEAD) alike, and for any repo checkout or worktree.
export function conflictedFiles(root) {
  try { return git(root, ["diff", "--name-only", "--diff-filter=U"]).trim().split("\n").filter(Boolean); }
  catch (e) { return []; }
}
// The branch new task branches fork from: prefer main/master, else current HEAD.
export function baseBranchName(root) {
  for (const b of ["main", "master"]) if (branchExists(root, b)) return b;
  return currentBranch(root) || "HEAD";
}

// The branch this task's WORK LANDS ON: its stored `target` (set at creation,
// changeable via retargetTask), falling back to the repo default. Read from the
// freshest copy of the metadata — the task branch tip when the branch exists
// (runStage/retargetTask commit there), else the working-tree stub written by
// createTask. Every fork/diff/review/finalize resolves through this one helper.
export function taskTarget(root, pipeline, task) {
  const branch = taskBranchName(pipeline, task);
  if (branchExists(root, branch)) {
    try {
      const t = JSON.parse(git(root, ["show", branch + ":" + rel.taskMeta(pipeline, taskDirAt(root, branch, pipeline, task))]));
      if (t && typeof t.target === "string" && t.target.trim()) return t.target.trim();
    } catch (e) { /* no metadata on the task branch yet */ }
  }
  try {
    const m = JSON.parse(fs.readFileSync(path.join(root, rel.taskMeta(pipeline, taskDirOn(root, pipeline, task))), "utf8"));
    if (m && typeof m.target === "string" && m.target.trim()) return m.target.trim();
  } catch (e) { /* no working-tree metadata */ }
  return baseBranchName(root);
}

// Local branch names (heads only), sorted — the menu the UI offers as targets.
export function listBranches(root) {
  if (!isGitRepo(root)) return [];
  try {
    return git(root, ["for-each-ref", "--format=%(refname:short)", "refs/heads/"]).trim()
      .split("\n").map((s) => s.trim()).filter(Boolean).sort();
  } catch (e) { return []; }
}

export function validRef(ref, label = "ref") {
  if (!ref || typeof ref !== "string" || !ref.trim()) return "missing " + label;
  if (safeRef(ref) === "x" && ref.trim().toLowerCase() !== "x") return label + " needs at least one letter or digit (got " + JSON.stringify(ref) + ")";
  return null;
}

// ── worktree location (beside the repo) ─────────────────────────────────────

// Worktrees live as a VISIBLE sibling of the repo — <repo>.bridza-tasks/<pipeline>/<task>
// — so the task branch is browseable and runnable, not buried in a cache dir.
// BRIDZA_WORKTREE_DIR overrides the base wholesale (tests point it at a temp dir).
// ── where a task lives on disk ───────────────────────────────────────────────
// A task's logical id ("kanban-archive-issue-cards") is not its folder name.
// Under the zero-padded naming contract a task's folder is "<padded-ref>-<id>",
// so a plain listing sorts by creation order; tasks created before the contract
// keep their bare-slug folder forever. Both forms coexist — refs.json,
// plan.json and every bridza/* branch name stay keyed by the PLAIN id — so
// every on-disk lookup resolves the id to whichever folder actually exists.
//
// Resolution order, in one place so reads and writes can never disagree:
//   1. a folder already there whose parsed id matches (padded form preferred)
//   2. the name the contract says it SHOULD have, from .bridza/refs.json —
//      this is what makes a write into a fresh worktree land on the padded name
//   3. the bare id, for a task with no #ref at all

function taskDirsIn(names, id) {
  return names.find((n) => { const d = parseTaskDir(n); return d.ref !== null && d.id === id; })
    || (names.includes(id) ? id : null);
}

function refFromDisk(treeRoot, key) {
  try { return (JSON.parse(fs.readFileSync(path.join(treeRoot, DATA_DIR, "refs.json"), "utf8")).refs || {})[key] || null; }
  catch (e) { return null; }
}

// Against a checked-out tree: the repo root OR a task worktree.
export function taskDirOn(treeRoot, pipeline, task) {
  const id = safeRef(task);
  let names = [];
  try {
    names = fs.readdirSync(path.join(treeRoot, rel.pipeline(pipeline)), { withFileTypes: true })
      .filter((e) => e.isDirectory()).map((e) => e.name);
  } catch (e) { /* pipeline dir not in this tree yet */ }
  return taskDirsIn(names, id)
    || taskDirName(pipeline, id, refFromDisk(treeRoot, safeRef(pipeline) + "/" + id));
}

// Against a branch tip, for `git show <branch>:<path>` reads. Falls back to the
// working tree so a task that exists in only one of the two still resolves.
export function taskDirAt(root, branch, pipeline, task) {
  const id = safeRef(task);
  let names = [];
  try {
    names = git(root, ["ls-tree", "--name-only", branch, rel.pipeline(pipeline) + "/"])
      .split("\n").filter(Boolean).map((l) => l.replace(/\/$/, "")).map((l) => l.slice(l.lastIndexOf("/") + 1));
  } catch (e) { /* no such branch, or no pipeline dir on it */ }
  return taskDirsIn(names, id) || taskDirOn(root, pipeline, task);
}

export function worktreeBase(root) {
  if (process.env.BRIDZA_WORKTREE_DIR) return process.env.BRIDZA_WORKTREE_DIR;
  const abs = path.resolve(root);
  return path.join(path.dirname(abs), path.basename(abs) + ".bridza-tasks");
}
export function taskWorktree(root, pipeline, task) {
  return path.join(worktreeBase(root), safeRef(pipeline), safeRef(task));
}

// A merge conflict left BEHIND by an earlier finalize attempt. Either the repo's
// own checkout is mid-conflict (in-place), or the disposable `_finalize`
// worktree — which finalize now KEEPS on conflict — is still there holding the
// markers. The `_finalize` worktree is checked whatever branch it holds — a
// merge paused into ANOTHER target must be surfaced too, never deleted by a
// finalize into a different branch. Returns { dir, files, target } | null.
// The paused merge is one per repo (one target checkout), so the task that
// parked it is written down next to it: another task's finalize must be told
// "someone else's merge is paused", never handed this conflict as its own.
const conflictOwnerFile = (root) => path.join(worktreeBase(root), "_finalize.owner");
const conflictOwner = (root) => { try { return fs.readFileSync(conflictOwnerFile(root), "utf8").trim() || null; } catch (e) { return null; } };
const setConflictOwner = (root, key) => { try { if (key) { fs.mkdirSync(worktreeBase(root), { recursive: true }); fs.writeFileSync(conflictOwnerFile(root), key); } else fs.rmSync(conflictOwnerFile(root), { force: true }); } catch (e) { /* best effort */ } };
const ownedByOther = (root, pipeline, task) => { const o = conflictOwner(root); return o && pipeline && task && o !== safeRef(pipeline) + "/" + safeRef(task) ? o : null; };
export function pendingConflict(root, target) {
  const owner = conflictOwner(root);
  if (currentBranch(root) === target) {
    const files = conflictedFiles(root);
    if (files.length) return { dir: path.resolve(root), files, target, owner };
  }
  const mwt = path.join(worktreeBase(root), "_finalize");
  try {
    if (fs.existsSync(path.join(mwt, ".git"))) {
      const files = conflictedFiles(mwt);
      if (files.length || git(mwt, ["status", "--porcelain"]).trim()) return { dir: path.resolve(mwt), files, target: currentBranch(mwt) || target, owner };
    }
  } catch (e) { /* not a mid-finalize worktree */ }
  return null;
}

// ── task branch + worktree lifecycle ────────────────────────────────────────

export function ensureTaskBranch(root, pipeline, task) {
  const bad = validRef(pipeline, "pipeline") || validRef(task, "task");
  if (bad) return { ok: false, error: bad };
  if (!isGitRepo(root)) return { ok: false, error: "not a git repository" };
  if (!hasCommits(root)) return { ok: false, error: "repo has no commits yet — make an initial commit first" };
  const branch = taskBranchName(pipeline, task);
  try {
    if (!branchExists(root, branch)) git(root, ["branch", branch, taskTarget(root, pipeline, task)]);
  } catch (e) {
    return { ok: false, error: "git rejected branch " + branch + ": " + firstLine(e) };
  }
  return { ok: true, branch };
}

// One worktree per task, a FULL checkout of the task branch — so the branch is
// independently runnable (the user debugs the program in this worktree in
// parallel with other tasks, then merges). workingDir is kept for prompt/output
// scoping only; it no longer sparse-limits the checkout.
export function ensureTaskWorktree(root, pipeline, task, { workingDir = "." } = {}) {
  const t = ensureTaskBranch(root, pipeline, task);
  if (!t.ok) return t;
  const wt = taskWorktree(root, pipeline, task);
  if (!fs.existsSync(path.join(wt, ".git"))) {
    fs.mkdirSync(path.dirname(wt), { recursive: true });
    try { git(root, ["worktree", "prune"]); } catch (e) { /* fine */ }
    git(root, ["worktree", "add", wt, t.branch]);
  } else {
    // un-sparse any worktree created by an older (sparse) version, so the whole
    // tree — every change on the branch — is materialised and runnable.
    try { if (git(wt, ["sparse-checkout", "list"]).trim()) git(wt, ["sparse-checkout", "disable"]); } catch (e) { /* not sparse */ }
  }
  seedTaskFiles(root, wt, pipeline, task);
  return { ok: true, branch: t.branch, worktree: wt };
}

// The task branch forks from main/master, but the task itself (metadata.json
// with its flow + stage list, context.md) was committed on whatever branch the
// repo had checked out. Copy the task's identity into the worktree so the first
// run doesn't write a blank, flow-less metadata (a Bugfix task suddenly showing
// every flow's stages, STLC first); the first stage commit carries it.
function seedTaskFiles(root, wt, pipeline, task) {
  const readJ = (f) => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch (e) { return null; } };
  const td = taskDirOn(root, pipeline, task);
  const ctx = rel.taskContext(pipeline, td), metaRel = rel.taskMeta(pipeline, td);
  try {
    if (!fs.existsSync(path.join(wt, ctx)) && fs.existsSync(path.join(root, ctx))) {
      fs.mkdirSync(path.dirname(path.join(wt, ctx)), { recursive: true });
      fs.copyFileSync(path.join(root, ctx), path.join(wt, ctx));
    }
    const src = readJ(path.join(root, metaRel));
    const cur = readJ(path.join(wt, metaRel));
    const next = cur ? healTaskFlow(cur, src) : src;
    if (next && next !== cur) writeTaskMeta(wt, pipeline, td, next);
  } catch (e) { /* best-effort: a run still works, just without the seed */ }
}

// A task branch forks from main, so a task created while another branch was
// checked out can land on its branch WITHOUT its metadata; the first run then
// wrote a blank one and the task lost its flow. Re-adopt the flow + its stage
// list (and identity) from a copy that still has them.
export function healTaskFlow(cur, src) {
  if (!cur || cur.flow || cur.template || !src || !(src.flow || src.template)) return cur;
  return {
    ...cur,
    flow: src.flow || "", template: src.template || "", type: cur.type || src.type || "",
    title: cur.title || src.title, ref: cur.ref || src.ref, target: cur.target || src.target || "",
    stages: [...new Set([...(src.stages || []), ...(cur.stages || [])])],
  };
}

export function removeTaskWorktree(root, pipeline, task) {
  const wt = taskWorktree(root, pipeline, task);
  const removed = [];
  if (fs.existsSync(wt)) {
    try { git(root, ["worktree", "remove", "--force", wt]); }
    catch (e) { fs.rmSync(wt, { recursive: true, force: true }); }
    removed.push(wt);
  }
  try { git(root, ["worktree", "prune"]); } catch (e) { /* not a repo */ }
  return { ok: true, removed };
}

// Launch VS Code on a folder in a NEW window, preferring the `code` CLI, then
// the macOS app, then a clear "install the code CLI" error. Shared by opening a
// task's worktree and handing a merge conflict over to the editor. `extraPaths`
// are opened as tabs alongside the folder (used for conflicted files).
function launchEditor(dir, extraPaths = []) {
  const extras = extraPaths.map((p) => path.resolve(dir, String(p)));
  const tries = [
    ["code", ["-n", dir, ...extras]],
    ["open", ["-na", "Visual Studio Code", "--args", "-n", dir, ...extras]],
  ];
  for (const [bin, args] of tries) {
    try { execFileSync(bin, args, { timeout: 15000, stdio: "ignore" }); return { ok: true, dir }; }
    catch (e) { /* try next */ }
  }
  return { ok: false, dir, error: "couldn't launch VS Code — install the 'code' CLI (VS Code → Cmd+Shift+P → \"Shell Command: Install 'code' command in PATH\")" };
}
// Open ANY folder in a new VS Code window — used to hand a merge conflict over
// to the editor: its Source Control auto-detects the `UU` entries and shows
// "Merge Changes" with Accept Current / Accept Incoming / Accept Both and the
// integrated 3-way merge editor. Conflicted files passed in `paths` open as
// tabs, where VS Code's CodeLens offers the same Accept buttons in place.
export function openDir(dir, paths = []) { return launchEditor(path.resolve(dir), paths); }

// Open the task's branch in a new VS Code window. The branch is checked out in
// its worktree (outside the repo); ensure it exists, then launch `code -n` on
// it. Falls back to the macOS app, then to a clear "install the code CLI" error.
export function openWorktree(root, pipeline, task, { workingDir = "." } = {}) {
  const wt = ensureTaskWorktree(root, pipeline, task, { workingDir });
  if (!wt.ok) return wt;
  // refresh the human-readable dashboard from current metadata so opening the
  // worktree always shows up-to-date time/prompts — even for tasks whose runs
  // predate the README feature.
  try {
    const meta = readTaskMeta(wt.worktree, pipeline, task);
    const rp = rel.task(pipeline, taskDirOn(wt.worktree, pipeline, task)) + "/README.md";
    fs.writeFileSync(path.join(wt.worktree, rp), renderTaskReadme(meta));
    git(wt.worktree, ["add", "--", rp]);
    if (git(wt.worktree, ["diff", "--cached", "--name-only"]).trim())
      git(wt.worktree, ["-c", "user.name=bridza", "-c", "user.email=bridza@local", "commit", "-m", `bridza: refresh ${safeRef(pipeline)}/${safeRef(task)} README`]);
  } catch (e) { /* best-effort */ }
  // open the worktree AND surface the README dashboard in a tab, so the data is
  // visible even if the editor's file tree hasn't refreshed.
  const readmeAbs = path.join(wt.worktree, rel.task(pipeline, taskDirOn(wt.worktree, pipeline, task)), "README.md");
  const readmeArgs = fs.existsSync(readmeAbs) ? [readmeAbs] : [];
  const tries = [
    ["code", ["-n", wt.worktree, ...readmeArgs]],
    ["open", ["-na", "Visual Studio Code", "--args", "-n", wt.worktree, ...readmeArgs]],
  ];
  for (const [bin, args] of tries) {
    try { execFileSync(bin, args, { timeout: 15000, stdio: "ignore" }); return { ok: true, worktree: wt.worktree, branch: wt.branch }; }
    catch (e) { /* try next */ }
  }
  return { ok: false, error: "couldn't launch VS Code — install the 'code' CLI (VS Code → Cmd+Shift+P → \"Shell Command: Install 'code' command in PATH\")", worktree: wt.worktree };
}

// ── task metadata (the per-task tracking store, lives on the task branch) ─────

function readTaskMeta(wtOrRoot, pipeline, task) {
  const f = path.join(wtOrRoot, rel.taskMeta(pipeline, taskDirOn(wtOrRoot, pipeline, task)));
  if (!fs.existsSync(f)) return { v: 1, pipeline: safeRef(pipeline), task: safeRef(task), tracking: {} };
  try {
    const j = JSON.parse(fs.readFileSync(f, "utf8"));
    if (!j.tracking || typeof j.tracking !== "object") j.tracking = {};
    return j;
  } catch (e) { return { v: 1, pipeline: safeRef(pipeline), task: safeRef(task), tracking: {} }; }
}
function writeTaskMeta(wtOrRoot, pipeline, task, meta) {
  const f = path.join(wtOrRoot, rel.taskMeta(pipeline, taskDirOn(wtOrRoot, pipeline, task)));
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, JSON.stringify(meta, null, 2) + "\n");
}

// Session reuse (opt-in per task): the LLM session id per (task, tool) lives in
// a NON-committed sidecar under .git — session memory is machine-local, so it
// stays OUT of the reproducible commit history. Reset = drop the task's entry.
function sessionsFile(root) { return path.join(root, ".git", "bridza-sessions.json"); }
function readSessions(root) { try { return JSON.parse(fs.readFileSync(sessionsFile(root), "utf8")); } catch (e) { return {}; } }
function writeSessions(root, obj) { try { fs.writeFileSync(sessionsFile(root), JSON.stringify(obj, null, 2)); } catch (e) { /* best-effort */ } }
export function getTaskSession(root, pipeline, task, tool) {
  return (readSessions(root)[safeRef(pipeline) + "/" + safeRef(task)] || {})[tool] || null;   // { id, model } | null
}
export function setTaskSession(root, pipeline, task, tool, rec) {
  const all = readSessions(root), k = safeRef(pipeline) + "/" + safeRef(task);
  all[k] = { ...(all[k] || {}), [tool]: rec };
  writeSessions(root, all);
}
export function clearTaskSessions(root, pipeline, task) {
  const all = readSessions(root), k = safeRef(pipeline) + "/" + safeRef(task);
  if (all[k]) { delete all[k]; writeSessions(root, all); }
}

// A human-readable mirror of the task metadata, written next to it so the data
// is browsable in any editor (not buried in JSON).
// The task's worktree README — the human story of the task, opened in VS Code.
// Synthesized from a 10-UX-expert pass: one entry file (not many), a progress
// bar + at-a-glance table, then a per-stage Asked→Output narrative with the
// opencode session id. Machine detail (runs[], hashes) stays in metadata.json.
function fmtSecs(sec) { sec = Math.round(Number(sec) || 0); if (!sec) return "—"; const m = Math.floor(sec / 60), s = sec % 60; return m ? `${m}m ${s}s` : `${s}s`; }
const STAGE_GLYPH = { done: "✅", running: "🔄", failed: "❌", idle: "⏳" };
const glyph = (s) => STAGE_GLYPH[s] || "⏳";
function renderTaskReadme(meta) {
  const tracking = meta.tracking || {};
  const id = meta.id || meta.task || "task";
  const branch = meta.branch || (meta.pipeline && (meta.task || meta.id) ? "bridza/" + meta.pipeline + "/" + (meta.task || meta.id) : "");
  // union of declared stages and any stage that has tracking, so the story
  // shows everything that ran even if the metadata's `stages` list is stale.
  const stageIds = [...new Set([...(meta.stages || []), ...Object.keys(tracking)])];
  const st = (sid) => tracking[sid] || {};
  const done = stageIds.filter((s) => st(s).status === "done").length;
  const totalSec = stageIds.reduce((a, s) => a + (st(s).seconds || 0), 0);
  const allDone = stageIds.length > 0 && done === stageIds.length;
  const filled = stageIds.length ? Math.round((done / stageIds.length) * 16) : 0;
  const bar = "█".repeat(filled) + "░".repeat(16 - filled);
  const overall = meta.finalized ? "✨ finalized → " + (meta.target || "main") : (allDone ? "🎉 all stages done" : (meta.status || "in-progress"));
  const titleGlyph = meta.finalized ? "✨" : (allDone ? "✅" : (stageIds.some((s) => st(s).status === "running") ? "🔄" : "⏳"));

  const L = [
    `# ${titleGlyph} ${meta.title || id}`,
    "",
    `\`${branch}\`${meta.pipeline ? "  ·  pipeline `" + meta.pipeline + "`" : ""}`,
    "",
    `\`${bar}\`  **${done}/${stageIds.length}** stages  ·  ${fmtSecs(totalSec)} tracked  ·  ${overall}`,
    "",
    "## At a glance",
    "",
    "| # | Stage | Status | Time | Output | Runs |",
    "|--:|-------|--------|------|--------|-----:|",
  ];
  stageIds.forEach((sid, i) => {
    const tr = st(sid);
    const runs = tr.runs || [];
    const nFiles = ((runs[runs.length - 1] || {}).files || []).length;
    L.push(`| ${i + 1} | ${sid} | ${glyph(tr.status)} ${tr.status || "idle"} | ${fmtSecs(tr.seconds)} | ${nFiles ? nFiles + " file" + (nFiles === 1 ? "" : "s") : "—"} | ${runs.length || "—"} |`);
  });

  L.push("", "## The story", "");
  stageIds.forEach((sid, i) => {
    const tr = st(sid);
    const runs = tr.runs || [];
    const last = runs[runs.length - 1] || {};
    L.push(`### ${i + 1}. ${sid} — ${glyph(tr.status)} ${tr.status || "idle"}${tr.seconds ? " · " + fmtSecs(tr.seconds) : ""}${runs.length > 1 ? " · " + runs.length + " runs" : ""}`);
    if (!runs.length) { L.push("", "_not run yet_", ""); return; }
    if (last.prompt) L.push("", "**Asked** — " + last.prompt.replace(/\s+/g, " ").trim().slice(0, 300));
    if (last.files && last.files.length) L.push("", "**Output** — " + last.files.map((f) => "`" + f + "`").join(", "));
    const trail = [];
    if (last.tool) trail.push(last.tool + (last.model ? "/" + last.model : ""));
    if (last.sessionId) trail.push("session `" + last.sessionId + "`");
    trail.push("exit " + (last.exit == null ? "?" : last.exit));
    L.push("", "<sub>" + trail.join(" · ") + "</sub>", "");
  });

  L.push("---", "", "<sub>✅ done · 🔄 running · ⏳ pending · ❌ failed — auto-generated from `metadata.json`, the same data Bridza shows.</sub>", "");
  return L.join("\n");
}

function commitWorktree(wt, message) {
  git(wt, ["add", "-A"]);
  const staged = git(wt, ["diff", "--cached", "--name-only"]).trim();
  if (!staged) return { committed: false, files: [] };
  git(wt, ["-c", "user.name=bridza", "-c", "user.email=bridza@local", "commit", "-m", message]);
  return { committed: true, sha: git(wt, ["rev-parse", "HEAD"]).trim(), files: staged.split("\n") };
}

// ── single-file editor (read + save one output file) ─────────────────────────
// #1 — read a task file's current content from its worktree (branch-tip state)
// and save an edit as EITHER an amend of the branch tip OR a fresh commit. The
// path is validated to stay inside the worktree — no traversal, no absolute.
function safeWorktreePath(W, relPath) {
  const p = String(relPath || "").replace(/\\/g, "/");
  if (!p || p.startsWith("/") || p.split("/").includes("..")) return null;
  const abs = path.resolve(W, p);
  return abs === W || abs.startsWith(W + path.sep) ? abs : null;
}

export function readTaskFile(root, { pipeline, task, path: relPath }) {
  const wt = ensureTaskWorktree(root, pipeline, task);
  if (!wt.ok) return { ok: false, error: wt.error };
  const abs = safeWorktreePath(wt.worktree, relPath);
  if (!abs) return { ok: false, error: "bad path" };
  try {
    if (!fs.existsSync(abs)) return { ok: true, exists: false, content: "" };
    const st = fs.statSync(abs);
    if (st.isDirectory()) return { ok: false, error: "that path is a directory" };
    if (st.size > 2 * 1024 * 1024) return { ok: false, error: "file too large to edit (" + Math.round(st.size / 1024) + " KB)" };
    const buf = fs.readFileSync(abs);
    if (buf.includes(0)) return { ok: false, error: "binary file — not editable" };
    return { ok: true, exists: true, content: buf.toString("utf8") };
  } catch (e) { return { ok: false, error: firstLine(e) }; }
}

export function saveTaskFile(root, { pipeline, task, path: relPath, content, amend, message }) {
  const wt = ensureTaskWorktree(root, pipeline, task);
  if (!wt.ok) return { ok: false, error: wt.error };
  const W = wt.worktree;
  const abs = safeWorktreePath(W, relPath);
  if (!abs) return { ok: false, error: "bad path" };
  try {
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content == null ? "" : String(content));
    git(W, ["add", "--", relPath]);
    // no actual change → no-op (never create an empty commit or a pointless amend)
    if (!git(W, ["diff", "--cached", "--name-only"]).trim())
      return { ok: true, committed: false, unchanged: true, branch: wt.branch };
    const author = ["-c", "user.name=bridza", "-c", "user.email=bridza@local"];
    if (amend) git(W, [...author, "commit", "--amend", "--no-edit"]);
    else git(W, [...author, "commit", "-m", String(message || "").trim() || ("bridza: edit " + relPath)]);
    return { ok: true, committed: true, amended: !!amend, sha: git(W, ["rev-parse", "HEAD"]).trim(), branch: wt.branch };
  } catch (e) { return { ok: false, error: firstLine(e) }; }
}

// ── attachments: files the user attached to a task from the board ─────────
// Stored under <task>/attachments/ on the task branch, one commit per upload.
// Names are slugged like every other on-disk name; a taken name gets -1, -2….
export function attachFiles(root, { pipeline, task, files }) {
  if (!Array.isArray(files) || !files.length) return { ok: false, error: "no files" };
  const wt = ensureTaskWorktree(root, pipeline, task);
  if (!wt.ok) return { ok: false, error: wt.error };
  const W = wt.worktree;
  const dirRel = rel.attachments(pipeline, taskDirOn(W, pipeline, task));
  try {
    fs.mkdirSync(path.join(W, dirRel), { recursive: true });
    const names = [];
    for (const f of files) {
      const ext = path.extname(String((f && f.name) || ""));
      const base = safeRef(path.basename(String((f && f.name) || ""), ext));
      const dot = ext.length > 1 ? "." + safeRef(ext.slice(1)) : "";
      let name = base + dot;
      for (let n = 1; fs.existsSync(path.join(W, dirRel, name)); n++) name = base + "-" + n + dot;
      fs.writeFileSync(path.join(W, dirRel, name), Buffer.from(String((f && f.data) || ""), "base64"));
      names.push(name);
    }
    git(W, ["add", "--", dirRel]);
    git(W, ["-c", "user.name=bridza", "-c", "user.email=bridza@local", "commit", "-m",
      `bridza: attach ${names.length} file${names.length === 1 ? "" : "s"} · ${safeRef(pipeline)}/${safeRef(task)}`, "--", dirRel]);
    return { ok: true, files: names, sha: git(W, ["rev-parse", "HEAD"]).trim(), branch: wt.branch };
  } catch (e) { return { ok: false, error: firstLine(e) }; }
}

// Repo-relative paths of a task's attachments, read from its branch tip.
export function listAttachments(root, pipeline, task) {
  const branch = taskBranchName(pipeline, task);
  if (!branchExists(root, branch)) return [];
  try { return git(root, ["ls-tree", "--name-only", branch, rel.attachments(pipeline, taskDirAt(root, branch, pipeline, task)) + "/"]).split("\n").filter(Boolean); }
  catch (e) { return []; }
}

// The stage prompt's pointer to those files, so the agent can open them.
export function attachmentsBlock(root, pipeline, task) {
  const files = listAttachments(root, pipeline, task);
  return files.length ? "## Attachments\n\n" + files.map((f) => "- " + f).join("\n") : "";
}

// ── live run registry ───────────────────────────────────────────────────────
// The in-process truth of what is running RIGHT NOW. Committed metadata can say
// "running" forever after a crashed run; this registry can't — entries exist
// only while runStage is actually executing in this server process. Each entry
// keeps a kill handle so the user can stop a run from the app.
const ACTIVE_RUNS = new Map();
export function listActiveRuns(root) {
  const abs = root ? path.resolve(root) : null;
  return [...ACTIVE_RUNS.values()].filter((r) => !abs || r.root === abs).map(({ pipeline, task, stage, tool, startedAt }) => ({ pipeline, task, stage, tool, startedAt }));
}
// What a run printed lives HERE, not in the client's socket: the page can be
// refreshed, closed, or opened elsewhere and re-attach to the same run — the
// text so far is replayed, the rest streams live. Finished runs stay around
// (per stage, newest wins) so a run that failed while nobody was watching
// still shows its output and the reason afterwards.
const LOG_CAP = 64000;
const RECENT_RUNS = new Map();   // "<root>|<pipeline>/<task>/<stage>" → the last finished run
const RECENT_CAP = 200;
const runText = (ev) => {
  if (ev.t === "out") return String(ev.d || "");
  if (ev.t === "cmd") return "\n$ " + ev.cmd + "\n";
  if (ev.t === "meta") return "⎇ " + ev.branch + "\n";
  if (ev.t === "commit") return "\n● " + ev.phase + " commit " + String(ev.sha || "").slice(0, 7) + "\n";
  if (ev.t === "session") return "\n⛁ " + ev.tool + " session " + ev.sessionId + "\n";
  return "";
};
function rememberRun(r, endObj) {
  const k = r.root + "|" + r.pipeline + "/" + r.task + "/" + r.stage;
  RECENT_RUNS.delete(k);
  RECENT_RUNS.set(k, { pipeline: r.pipeline, task: r.task, stage: r.stage, tool: r.tool, startedAt: r.startedAt, finishedAt: nowISO(),
    status: endObj.status || (endObj.exit ? "failed" : "done"), exit: endObj.exit, error: endObj.error || null, log: r.log() });
  while (RECENT_RUNS.size > RECENT_CAP) RECENT_RUNS.delete(RECENT_RUNS.keys().next().value);
}
// Attach to a stage's run: replays what it printed so far, then streams the
// rest until its {t:"end"}. A run that already finished replays its text and
// its end (marked `replayed`); no run at all ends immediately with `none`.
// Returns { done, detach } — detach when the client goes away.
export function attachRun(root, pipeline, task, stage, emit) {
  const abs = path.resolve(root), p = safeRef(pipeline), t = safeRef(task), st = safeRef(stage);
  for (const r of ACTIVE_RUNS.values()) {
    if (r.root !== abs || r.pipeline !== p || r.task !== t || r.stage !== st) continue;
    emit({ t: "replay", live: true, log: r.log(), startedAt: r.startedAt, tool: r.tool, wallSeconds: r.wallSeconds });
    let listener;
    const done = new Promise((resolve) => {
      listener = (ev) => { emit(ev); if (ev.t === "end") resolve(ev); };
      r.listeners.add(listener);
    });
    return { done, detach: () => r.listeners.delete(listener) };
  }
  const rec = RECENT_RUNS.get(abs + "|" + p + "/" + t + "/" + st);
  if (rec) {
    emit({ t: "replay", live: false, log: rec.log, startedAt: rec.startedAt, finishedAt: rec.finishedAt, tool: rec.tool });
    const end = { t: "end", replayed: true, exit: rec.exit, status: rec.status, error: rec.error };
    emit(end);
    return { done: Promise.resolve(end), detach() { } };
  }
  const none = { t: "end", none: true };
  emit(none);
  return { done: Promise.resolve(none), detach() { } };
}

// Stop the live run(s) of a task (optionally one stage). SIGTERM the tool's
// process; runStage's close handler then records the run as "stopped" and
// commits the result, so the timeline shows the stop — not a phantom crash.
export function stopRuns(root, pipeline, task, stage) {
  const abs = path.resolve(root), p = safeRef(pipeline), t = safeRef(task), s = stage ? safeRef(stage) : null;
  let stopped = 0;
  for (const r of ACTIVE_RUNS.values()) {
    if (r.root !== abs || r.pipeline !== p || r.task !== t || (s && r.stage !== s)) continue;
    if (typeof r.kill === "function") { try { r.kill(); stopped++; } catch (e) { /* already gone */ } }
  }
  return { ok: stopped > 0, stopped, error: stopped ? undefined : "no live run for that task" };
}

// ── focused context: linked tickets injected into the stage prompt ──────────
// plan.json carries links: { "<pipeline>/<task>": ["<pipeline>/<task>", …] } —
// the tickets the user attached to a task as context. Each linked ticket's
// title + context.md is folded into the prompt so it shapes the work directly.
// `makeRel` is a rel.* builder (rel.taskMeta, rel.taskContext) rather than a
// finished path: the task's folder name can only be resolved here, once the
// branch it will be read from is known.
function readTaskField(root, pipeline, task, makeRel) {
  const branch = taskBranchName(pipeline, task);
  const relPath = makeRel(pipeline, taskDirAt(root, branch, pipeline, task));
  if (branchExists(root, branch)) {
    try { return git(root, ["show", branch + ":" + relPath]); } catch (e) { /* fall through */ }
  }
  try { return fs.readFileSync(path.join(root, relPath), "utf8"); } catch (e) { return ""; }
}
export function focusedContext(root, pipeline, task) {
  let plan;
  try { plan = JSON.parse(fs.readFileSync(path.join(root, rel.plan()), "utf8")); } catch (e) { return ""; }
  const links = (plan && plan.links && plan.links[safeRef(pipeline) + "/" + safeRef(task)]) || [];
  if (!Array.isArray(links) || !links.length) return "";
  let refs = {};
  try { refs = JSON.parse(fs.readFileSync(path.join(root, DATA_DIR, "refs.json"), "utf8")).refs || {}; } catch (e) { /* none yet */ }
  const blocks = [];
  for (const key of links.slice(0, 8)) {
    const [lp, lt] = String(key).split("/");
    if (!lp || !lt) continue;
    let title = lt, ref = refs[key] ? "#" + refs[key] + " " : "";
    try {
      const m = JSON.parse(readTaskField(root, lp, lt, rel.taskMeta) || "{}");
      if (m.title) title = m.title;
      if (!ref && m.ref) ref = "#" + m.ref + " ";
    } catch (e) { /* no metadata — use the id */ }
    const ctx = (readTaskField(root, lp, lt, rel.taskContext) || "").trim();
    blocks.push(`### ${ref}${title} (${key})\n${ctx || "(no written context)"}`);
  }
  if (!blocks.length) return "";
  return "## Focused context — linked tickets (weigh these heavily in this work)\n\n" + blocks.join("\n\n");
}

// ── CLI tool detection + the stage runner ───────────────────────────────────

// Sent to the tool when a stage is run with no typed prompt — the stage still
// works off its system prompt + upstream outputs instead of erroring on "".
export const DEFAULT_STAGE_PROMPT = "Continue this stage from the output of previous stages.";

export function toolAvailable(bin) {
  try { execFileSync("which", [bin], { stdio: "pipe" }); return true; } catch (e) { return false; }
}

// Models a tool can run, for the per-run model picker. Empty selection always
// means "the tool's own default" — Bridza never forces a model. Cached for the
// server's lifetime (opencode's list is ~200 entries and costs ~0.5s).
const MODEL_CACHE = new Map();
export function listModels(toolId) {
  if (MODEL_CACHE.has(toolId)) return MODEL_CACHE.get(toolId);
  let models = [];
  try {
    if (toolId === "opencode")
      models = execFileSync("opencode", ["models"], { encoding: "utf8", timeout: 20000, stdio: ["ignore", "pipe", "pipe"] })
        .split("\n").map((s) => s.trim()).filter(Boolean);
    else if (toolId === "claude") models = ["sonnet", "opus", "haiku"];   // --model aliases; no list command
  } catch (e) { /* no list → the picker still offers "tool default" + free text */ }
  MODEL_CACHE.set(toolId, models);
  return models;
}
export function resolveTool(toolId) {
  if (process.env.BRIDZA_TOOL_OVERRIDE) {
    try { const o = JSON.parse(process.env.BRIDZA_TOOL_OVERRIDE); return { id: toolId, bin: o.bin, args: () => o.args, stream: o.stream }; }
    catch (e) { /* fall through */ }
  }
  return CLI_TOOLS.find((t) => t.id === toolId) || null;
}

// Resolve the tool a stage will ACTUALLY run with. A pipeline can pin a tool
// (e.g. "opencode") that isn't installed on this machine; spawning it dies with
// ENOENT and stops the Automate chain. So substitute the first installed CLI
// agent instead of failing. Returns { tool, toolId, fellBackFrom? } or { error }.
// `isAvailable` is injectable for tests; BRIDZA_TOOL_OVERRIDE always resolves.
export function resolveRunnableTool(toolId, isAvailable = toolAvailable) {
  const tool = resolveTool(toolId);
  if (!tool) return { error: "unknown tool: " + toolId };
  if (process.env.BRIDZA_TOOL_OVERRIDE || isAvailable(tool.bin)) return { tool, toolId };
  const alt = CLI_TOOLS.find((t) => isAvailable(t.bin));
  if (!alt) return { error: "no CLI agent installed — install one of: " + CLI_TOOLS.map((t) => t.bin).join(", ") };
  return { tool: resolveTool(alt.id), toolId: alt.id, fellBackFrom: toolId };
}

// ── AI pipeline recommender ─────────────────────────────────────────────────
// ── plan-gate enforcement ────────────────────────────────────────────────────
// A task is DONE for gating purposes when it's finalized, or every one of its
// stages is tracked done. Tracking lives on the task's branch tip (runs commit
// there, not to main), so read the branch first; fall back to the working tree.
function taskDoneForGate(root, key) {
  const [p, t] = key.split("/");
  let meta;
  try { meta = JSON.parse(readTaskField(root, p, t, rel.taskMeta)); }
  catch (e) { return false; }
  if (meta.finalized) return true;
  const stages = [...new Set([...(meta.stages || []), ...Object.keys(meta.tracking || {})])];
  return stages.length > 0 && stages.every((s) => meta.tracking && meta.tracking[s] && meta.tracking[s].status === "done");
}

// Non-null = a human-readable reason this task may not run yet.
export function blockedByPlan(root, pipeline, task) {
  let deps;
  try { deps = JSON.parse(fs.readFileSync(path.join(root, rel.plan()), "utf8")).deps || {}; }
  catch (e) { return null; }   // no plan file → nothing gated
  const gate = deps[safeRef(pipeline) + "/" + safeRef(task)];
  if (!gate) return null;
  const keys = [...new Set([...(gate.all || []), ...(gate.any || [])])];
  const done = new Set(keys.filter((k) => taskDoneForGate(root, k)));
  if (gateSatisfied(gate, done)) return null;
  const waiting = keys.filter((k) => !done.has(k));
  return "blocked by the plan — waiting on: " + waiting.join(", ") + " (finish those tasks first, or remove the dependency in Plan)";
}

// Given a free-text project description, ask the available CLI tool to pick
// the most relevant starter pipelines. Returns an array of
// { id, label, reason, score } sorted by relevance.
// derived from STARTER_PIPELINES so the recommender can never drift from the
// actual catalog (flow names + stage sequences straight from the source)
const CATALOG_SUMMARY = STARTER_PIPELINES.map((p) => ({
  id: p.id, label: p.label,
  summary: pipelineFlows(p).map((f) => f.name + " (" + f.stages.map((s) => s.name).join("→") + ")").join(", "),
}));

const DESC_MAX = 2000;

export function recommendPipelines(raw) {
  const description = String(raw || "").trim().slice(0, DESC_MAX);
  if (!description) return [];
  const catalog = CATALOG_SUMMARY.map((p) => `  - "${p.id}" = ${p.label}: ${p.summary}`).join("\n");
  const prompt = [
    "You are a pipeline recommender for Bridza. Each pipeline bundles stage flows (ordered sequences of AI-driven stages like Research → Design → Build → Review).",
    "",
    "Available pipelines:",
    catalog,
    "",
    "The user describes what they are building. Recommend which pipelines fit. Consider:",
    "- What business functions does the project need? (engineering, marketing, sales, support...)",
    "- What kind of work will the team do regularly?",
    "- Which stage flows match their workflow?",
    "",
    "---BEGIN USER DESCRIPTION---",
    description,
    "---END USER DESCRIPTION---",
    "",
    "Respond ONLY with a JSON array of objects:",
    '  [ { "id": "<pipeline-id>", "reason": "<one-sentence why>", "score": <1-10> } ]',
    "Example:",
    '  [{"id":"engineering","reason":"Building a software product from scratch","score":9},{"id":"product","reason":"Defining the product vision and requirements","score":7}]',
    "Return [] if none fit. No preamble, no explanation, no markdown fences — pure JSON array.",
  ].join("\n");

  for (const id of ["opencode", "claude"]) {
    const tool = resolveTool(id);
    if (!tool) continue;
    try {
      const out = execFileSync(tool.bin, tool.args({ prompt, system: "", model: "" }), { encoding: "utf8", timeout: 60000, stdio: ["ignore", "pipe", "pipe"] });
      // Find the first `[` and last `]` on their own lines to extract JSON
      const lines = out.split("\n");
      const start = lines.findIndex((l) => l.trim().startsWith("["));
      const end = lines.findLastIndex((l) => l.trim().endsWith("]"));
      const json = start >= 0 && end >= start ? lines.slice(start, end + 1).join("\n") : out.trim();
      const parsed = JSON.parse(json);
      if (!Array.isArray(parsed)) return [];
      return parsed
        .filter((r) => r && r.id && CATALOG_SUMMARY.some((c) => c.id === r.id))
        .map((r) => {
          const id = r.id;
          const entry = CATALOG_SUMMARY.find((c) => c.id === id);
          const reason = String(r.reason || "").replace(/^["'`]+|["'`]+$/g, "").slice(0, 200);
          const score = r.score != null ? Math.min(10, Math.max(1, Math.round(Number(r.score)))) : 5;
          return { id, label: entry.label, reason, score };
        })
        .sort((a, b) => b.score - a.score);
    } catch (e) { /* try next tool */ }
  }
  return [];
}

// ── one-commit-per-stage helpers ────────────────────────────────────────────
// The task branch is a clean sequence: [base] → spec → build → review, ONE
// commit per stage. These find "the last commit that is still valid" when a
// stage (re)runs or is reopened: the newest commit that belongs to an EARLIER
// stage (or isn't a stage commit at all — the fork point / task scaffold).

const stageOfSubject = (s) => { const m = String(s || "").match(/^bridza\([^)]*\/([^/)]+)\):/); return m ? m[1] : null; };
export const stageOrderOf = (meta) => [...new Set([...(meta.stages || []), ...Object.keys(meta.tracking || {})])];

export function lastValidCommitBefore(W, order, sid) {
  const idx = order.indexOf(sid);
  if (idx < 0) return null;
  let log;
  try { log = git(W, ["log", "--format=%H%x1f%s"]).trim(); } catch (e) { return null; }
  for (const line of log ? log.split("\n") : []) {
    const [sha, subject] = line.split("\x1f");
    const st = stageOfSubject(subject);
    const sIdx = st ? order.indexOf(st) : -1;
    if (st && sIdx >= idx) continue;   // this stage's commit or a later stage's → to be dropped
    return sha;                        // earlier stage / non-stage commit — still valid
  }
  return null;
}

// ── one CLI agent's stdout → run events ─────────────────────────────────────
// Both the stage runner and the chat turn spawn the same agents and read the
// same schemas, so the mapping lives here once. `st` is the caller's state: the
// reader fills `st.sessionId` with the id the tool minted (announcing it once)
// and `st.toolError` with a failure the tool reported IN-BAND — opencode and
// claude both exit 0 on a provider error, so without this a dead run reads as
// "done". Returns the stdout handler to hand to the child process.
function toolStdoutReader(tool, toolId, emit, st) {
  const session = (id) => { if (id && !st.sessionId) { st.sessionId = id; emit({ t: "session", tool: toolId, sessionId: id }); } };
  const onJsonEvent = (ev) => {
    if (!ev || typeof ev !== "object") return;
    // tools that ship their own event mapper (claude) translate their schema
    // themselves; everything below is the opencode shape.
    if (typeof tool.onEvent === "function") {
      const r = tool.onEvent(ev) || {};
      session(r.session);
      if (r.out) emit({ t: "out", d: r.out });
      if (r.error) { st.toolError = r.error; emit({ t: "out", d: "\u2716 " + r.error + "\n" }); }
      return;
    }
    session(ev.sessionID);
    const p = ev.part || {};
    if (ev.type === "text" && typeof p.text === "string") emit({ t: "out", d: p.text + "\n" });
    else if (ev.type === "tool") emit({ t: "out", d: "\u00b7 " + (p.tool || p.name || "tool") + (p.state && p.state.status ? " (" + p.state.status + ")" : "") + "\n" });
    else if (ev.type === "step_finish" && p.tokens) emit({ t: "out", d: "\u00b7 step \u00b7 " + p.tokens.total + " tokens\n" });
    else if (ev.type === "error") {
      const e = ev.error || {};
      st.toolError = (e.data && e.data.message) || e.message || e.name || "tool reported an error";
      emit({ t: "out", d: "\u2716 " + st.toolError + "\n" });
    }
  };
  let jbuf = "";
  return (d) => {
    if (tool.stream !== "json") {
      const text = d.toString();
      // stdout-id tools (codex): sniff the minted session id from its output
      if (tool.sessionRe && !st.sessionId) { const m = text.match(tool.sessionRe); if (m) session(m[1]); }
      return emit({ t: "out", d: text });
    }
    jbuf += d.toString();
    let nl;
    while ((nl = jbuf.indexOf("\n")) >= 0) {
      const line = jbuf.slice(0, nl); jbuf = jbuf.slice(nl + 1);
      if (!line.trim()) continue;
      try { onJsonEvent(JSON.parse(line)); } catch (e) { emit({ t: "out", d: line + "\n" }); }
    }
  };
}

// Run one stage. Emits NDJSON-shaped events through `emit` and resolves with
// the final end event (never rejects). The timeline:
//   1. PROMPT commit — the run record (prompt, tool, model, startedAt) is
//      written into the task metadata and committed before the tool runs.
//   2. the tool runs in the task worktree, then any cmd.shell gates.
//   3. RESULT commit — outputs + the completed run record (exit, status,
//      finishedAt, seconds) are committed. Committed on success AND failure so
//      the timeline records what actually happened; a re-run appends a new
//      prompt/result pair (history is never lost).
// Events: {t:"meta"} {t:"out",d} {t:"cmd",cmd} {t:"commit",phase,sha} {t:"end",…}
export function runStage(root, body, emit) {
  return new Promise((resolve) => {
    let ended = false;
    let runKey = null;
    // keep the tail of everything the tool printed, so the run record can carry
    // WHY a run failed (persisted into the task metadata on the result commit)
    let outTail = "";
    // the full transcript (capped) + whoever is attached to it right now — the
    // page that started the run is just one listener among any number
    let log = "";
    const listeners = new Set();
    const rawEmit = emit;
    emit = (ev) => {
      if (ev.t === "out" && typeof ev.d === "string") outTail = (outTail + ev.d).slice(-4000);
      else if (ev.t === "cmd" && typeof ev.cmd === "string") outTail = (outTail + "$ " + ev.cmd + "\n").slice(-4000);
      log = (log + runText(ev)).slice(-LOG_CAP);
      rawEmit(ev);
      for (const l of listeners) { try { l(ev); } catch (e) { /* a dead attach must not break the run */ } }
    };
    const end = (obj) => {
      if (ended) return; ended = true;
      if (runKey) { const r = ACTIVE_RUNS.get(runKey); ACTIVE_RUNS.delete(runKey); if (r) rememberRun(r, obj); }
      emit({ t: "end", ...obj }); listeners.clear(); resolve(obj);
    };
    const { pipeline, task, stage, prompt, system, shell = [], workingDir = ".", stageContext, stageName, taskTitle, wallSeconds } = body || {};
    // the stage's saved pick backs every path that gets here without an explicit
    // one — a chain the window left behind, a stale client snapshot, another
    // window. An explicit body.tool always wins over it.
    const saved = stageRouting(root, pipeline, task, stage);
    const picked = resolveRunnableTool((body && body.tool) || saved.tool);
    if (picked.error) return end({ exit: 1, errorKind: picked.error.startsWith("unknown") ? "unknown-tool" : "no-tool", error: picked.error });
    const tool = picked.tool;
    const toolId = picked.toolId;
    if (picked.fellBackFrom) emit({ t: "out", d: "· " + picked.fellBackFrom + " not installed — falling back to " + toolId + "\n" });
    // a saved model belongs to the saved tool: never carry it onto another one
    const model = (body && body.model) || (saved.tool === toolId ? saved.model : "") || process.env["BRIDZA_" + String(toolId).toUpperCase() + "_MODEL"] || "";
    const bad = validRef(pipeline, "pipeline") || validRef(task, "task") || validRef(stage, "stage");
    if (bad) return end({ exit: 1, errorKind: "bad-ref", error: bad });
    // plan gate: a task wired behind others (a flow handoff, or hand-drawn
    // deps) can't run any stage until its upstream tasks are done
    const blocked = blockedByPlan(root, pipeline, task);
    if (blocked) return end({ exit: 1, status: "blocked", errorKind: "plan-gate", error: blocked });
    // one live stage per task: a second run (another window, a stale page, a
    // chain racing a manual press) would write the same branch from two sides
    for (const r of ACTIVE_RUNS.values()) {
      if (r.pipeline === safeRef(pipeline) && r.task === safeRef(task))
        return end({ exit: 1, status: "busy", errorKind: "busy",
          error: r.stage === CHAT_STAGE ? "a chat turn for this task is still running" : "another stage of this task is already running (" + r.stage + ")" });
    }
    runKey = safeRef(pipeline) + "/" + safeRef(task) + "/" + safeRef(stage) + "#" + Date.now();
    const runEntry = { root: path.resolve(root), pipeline: safeRef(pipeline), task: safeRef(task), stage: safeRef(stage), tool: toolId, startedAt: nowISO(), kill: null,
      wallSeconds: Math.floor(Number(wallSeconds) || 0), log: () => log, listeners };
    ACTIVE_RUNS.set(runKey, runEntry);
    // set true when the user stops the run — the close handler records
    // "stopped" instead of "failed" so the timeline tells the real story
    let stopRequested = false;

    let wt;
    try { wt = ensureTaskWorktree(root, pipeline, task, { workingDir }); }
    catch (e) { return end({ exit: 1, errorKind: "git", error: firstLine(e) }); }
    if (!wt.ok) return end({ exit: 1, errorKind: "git", error: wt.error });
    const W = wt.worktree;
    emit({ t: "meta", branch: wt.branch, worktree: W, pipeline: safeRef(pipeline), task: safeRef(task), stage: safeRef(stage) });

    // ---- 1. prepare the run (NO commit yet — one commit per stage, at the end)
    const startedAt = nowISO();
    const startMs = Date.now();
    const sid = safeRef(stage);
    // the task's folder inside the worktree — padded "<ref>-<id>" for tasks
    // born under the naming contract, the bare id for older ones
    const td = taskDirOn(W, pipeline, task);
    // what the tool's stream hands back: the LLM session id (opencode/codex mint
    // it, claude is given one) and any error it reported without a non-zero exit
    const st = { sessionId: null, toolError: null };
    let reuse = false;    // opt-in session reuse (task.reuseSession) for this run
    let sessionModel = model || "";   // only reuse a session when the model matches
    try {
      // ONE COMMIT PER STAGE: a re-run collapses the stage's previous commit
      // with a SOFT reset — history shrinks back to the last valid commit, but
      // the working tree (previous outputs, run records, prompts.md) is kept,
      // so iterative prompts like "fix the file you wrote" still work. The
      // final commit below then REPLACES the stage's commit.
      const preMeta = readTaskMeta(W, pipeline, task);
      const target = lastValidCommitBefore(W, stageOrderOf(preMeta), sid);
      if (target && git(W, ["rev-parse", "HEAD"]).trim() !== target) git(W, ["reset", "--soft", target]);

      // stage scaffold: context.md (NL) + outputs/ (.gitkeep so the empty dir
      // is real on first run; the agent fills it)
      fs.mkdirSync(path.join(W, rel.stageOutputs(pipeline, td, sid)), { recursive: true });
      const gk = path.join(W, rel.stageOutputs(pipeline, td, sid), ".gitkeep");
      if (!fs.existsSync(gk)) fs.writeFileSync(gk, "");
      if (typeof stageContext === "string") fs.writeFileSync(path.join(W, rel.stageContext(pipeline, td, sid)), stageContext);

      const meta = readTaskMeta(W, pipeline, task);
      // self-heal the task metadata so the README/app always have identity
      if (taskTitle && !meta.title) meta.title = taskTitle;
      if (!meta.branch) meta.branch = wt.branch;
      if (!Array.isArray(meta.stages)) meta.stages = [];
      if (!meta.stages.includes(sid)) meta.stages.push(sid);
      if (!meta.status) meta.status = "in-progress";
      // keep the saved pick in step with what actually runs — including a
      // fallback to another agent when the picked one isn't installed
      if (!meta.routing || typeof meta.routing !== "object") meta.routing = {};
      meta.routing[sid] = { tool: toolId, model: model || "" };
      const track = meta.tracking[sid] || (meta.tracking[sid] = { status: "idle", seconds: 0, runs: [] });
      track.status = "running";
      track.runs.push({ tool: toolId, model: model || null, prompt: prompt || "", startedAt, status: "running" });
      writeTaskMeta(W, pipeline, task, meta);
      // EVERY "Run stage" press appends the typed prompt to a human-readable
      // file next to the stage — .bridza/pipelines/<p>/<t>/<stage>/prompts.md —
      // carried by the stage's single commit, readable/greppable/diffable.
      const plog = path.join(W, rel.stage(pipeline, td, sid), "prompts.md");
      const entry = `## ${startedAt} · run ${track.runs.length} · ${toolId}${model ? " · " + model : ""}\n\n${(prompt && prompt.trim()) || "_(no prompt text — stage defaults)_"}\n\n`;
      if (!fs.existsSync(plog))
        fs.writeFileSync(plog, `# Prompt history — ${stageName || sid}\n\nOne entry per "Run stage" press (oldest first). The same text is in each\nrun record in metadata.json and in the stage's commit message.\n\n` + entry);
      else fs.appendFileSync(plog, entry);
    } catch (e) { return end({ exit: 1, errorKind: "git", error: "run setup failed: " + firstLine(e) }); }

    // ---- 2. run, then the stage's ONE commit ---------------------------------
    // one commit per run: 'exit' (stop path) and 'close' can BOTH fire — the
    // second call must not write a second stage commit.
    let resultDone = false;
    const resultCommit = (exit, status, errorKind, error) => {
      if (resultDone || ended) return;
      resultDone = true;
      // Only a fully-complete stage earns a commit. A failed/stopped run is
      // surfaced live (events + flash) but never committed, so the timeline
      // stays a clean sequence of done stages instead of accumulating error
      // commits. Drop the failed run's untracked partial output so it can't leak
      // into the next stage's commit; `clean -fd` only removes untracked files —
      // prior done output is tracked/staged and left intact (no data loss).
      if (status !== "done") {
        try { git(W, ["clean", "-fd"]); } catch (e) { /* best-effort scrub */ }
        return end({ exit, status, errorKind, error, branch: wt.branch, resultCommit: null, files: [], sessionId: st.sessionId });
      }
      try {
        // stage first so the changed-files list (minus scaffolding) can be
        // recorded INTO the metadata that this same commit will carry.
        git(W, ["add", "-A"]);
        const metaRel = rel.taskMeta(pipeline, td);
        const staged = git(W, ["diff", "--cached", "--name-only"]).trim();
        // the agent's output files — exclude bookkeeping (metadata, readme, gitkeep, prompts)
        const files = staged ? staged.split("\n").filter((f) => !f.endsWith(".gitkeep") && f !== metaRel && !f.endsWith("/README.md") && !f.endsWith("/prompts.md")) : [];
        const meta = readTaskMeta(W, pipeline, task);
        const track = meta.tracking[sid] || (meta.tracking[sid] = { status, seconds: 0, runs: [] });
        track.status = status;
        // record the REAL time spent: max of accumulated run-duration and the
        // live wall-clock the UI tracked for this stage (so the committed
        // metadata reflects what the app shows, not just the agent's runtime).
        track.seconds = Math.max((track.seconds || 0) + Math.round((Date.now() - startMs) / 1000), Math.floor(Number(wallSeconds) || 0));
        const r = track.runs[track.runs.length - 1] || {};
        Object.assign(r, { finishedAt: nowISO(), exit, status, files, sessionId: st.sessionId, error: error || null, log: outTail.trim() || null });
        writeTaskMeta(W, pipeline, task, meta);
        try { fs.writeFileSync(path.join(W, rel.task(pipeline, td), "README.md"), renderTaskReadme(meta)); } catch (e) { /* readme is best-effort */ }
        const rLines = [
          `bridza(${safeRef(pipeline)}/${safeRef(task)}/${sid}): ${status} · ${toolId} · exit ${exit}`
            + (files.length ? ` · ${files.length} file${files.length === 1 ? "" : "s"}` : ""),
          "", `Stage: ${stageName || sid}`, `Tool: ${toolId}${model ? " · " + model : ""}`,
        ];
        if (taskTitle) rLines.splice(3, 0, `Task: ${taskTitle}`);
        if (st.sessionId) rLines.push(`opencode-session: ${st.sessionId}`);
        if (prompt && prompt.trim()) rLines.push("", "Prompt:", prompt.trim().slice(0, 2000));
        rLines.push("", files.length ? `Files (${files.length}): ${files.slice(0, 12).join(", ")}${files.length > 12 ? ", …" : ""}` : "No file changes");
        if (error) rLines.push("", "Error: " + error);
        const c = commitWorktree(W, rLines.join("\n"));
        // record the stage's commit on the run record (needs a second metadata
        // write + amend so the sha lives inside the commit it names — skip the
        // amend dance; the UI resolves diffs from the timeline instead)
        if (c.committed) emit({ t: "commit", phase: "result", sha: c.sha });
        // remember this task's session so the next stage can resume it
        if (reuse && st.sessionId) setTaskSession(root, pipeline, task, toolId, { id: st.sessionId, model: sessionModel });
        end({ exit, status, errorKind, error, branch: wt.branch, resultCommit: c.sha || null, files, sessionId: st.sessionId });
      } catch (e) { end({ exit: exit || 1, status: "failed", errorKind: "git", error: "stage commit failed: " + firstLine(e), branch: wt.branch }); }
    };

    const childEnv = { ...process.env, PWD: W };
    const runShell = (i) => {
      if (i >= shell.length) return resultCommit(0, "done");
      const cmd = String(shell[i] || "").trim();
      if (!cmd) return runShell(i + 1);
      emit({ t: "cmd", cmd });
      const c = spawn("sh", ["-c", cmd], { cwd: W, env: childEnv, stdio: ["ignore", "pipe", "pipe"], detached: true });
      runEntry.kill = () => { stopRequested = true; killTree(c); };
      c.stdout.on("data", (d) => emit({ t: "out", d: d.toString() }));
      c.stderr.on("data", (d) => emit({ t: "out", d: d.toString() }));
      c.on("error", (e) => resultCommit(1, "failed", "shell", "shell `" + cmd + "` failed: " + firstLine(e)));
      // on a user stop, act on 'exit' — grandchildren may hold the stdio pipes
      // open long after the tool itself died, and 'close' waits for them.
      c.on("exit", () => { if (stopRequested) resultCommit(1, "stopped", "stopped", "stopped by user"); });
      c.on("close", (code) => stopRequested ? resultCommit(code || 1, "stopped", "stopped", "stopped by user")
        : code ? resultCommit(code, "failed", "shell", "shell `" + cmd + "` exited with code " + code) : runShell(i + 1));
    };

    // opencode streams one JSON event per line (tool.stream==="json"): surface the
    // assistant text + tool activity, and capture the opencode sessionID for the log.
    // CRUCIAL: opencode exits 0 even when the run died on a provider error — the
    // failure only appears as a {type:"error"} event. Capture it so the stage is
    // marked failed with the real reason instead of silently "done".
    const onStdout = toolStdoutReader(tool, toolId, emit, st);
    // focused context (linked tickets) rides along in the prompt — the linked
    // tasks' intent plays a bigger role in shaping this stage's work.
    const focus = focusedContext(root, pipeline, task);
    // An empty stage prompt must NOT error the tool: a stage with no typed input
    // still runs off its system prompt + upstream outputs. Default the text sent
    // to the tool (the stored run record keeps showing "no prompt — defaults").
    const basePrompt = (prompt && prompt.trim()) ? prompt : DEFAULT_STAGE_PROMPT;
    const fullPrompt = [String(basePrompt), focus, attachmentsBlock(root, pipeline, task)].filter(Boolean).join("\n\n");
    // session reuse (opt-in per task): one session per (tool, model) across the
    // task's stages. claude picks the id up front (start→resume); opencode/codex
    // mint it and we capture it below. A model change starts a fresh session.
    let session = null;
    reuse = !!tool.sessionIdSource && !!readTaskMeta(W, pipeline, task).reuseSession;
    if (reuse) {
      const prev = getTaskSession(root, pipeline, task, toolId);
      if (prev && prev.id && (prev.model || "") === sessionModel) {
        session = { id: prev.id, mode: "resume" };
        if (tool.sessionIdSource === "client") st.sessionId = prev.id;
      } else if (tool.sessionIdSource === "client") {
        st.sessionId = randomUUID();
        session = { id: st.sessionId, mode: "start" };
      }   // stream tools with no prior id: run fresh, capture the minted id below
      emit({ t: "out", d: "· session reuse ON — " + (session ? session.mode + " " + session.id : "new " + toolId + " session") + "\n" });
    }
    const args = tool.args({ prompt: fullPrompt, system, model, session });
    // show EXACTLY what gets executed (long args abbreviated for readability —
    // the full prompt text is in <stage>/prompts.md). Also flags when NO model
    // flag is passed, i.e. the tool's own configured default decides.
    const shownArgs = args.map((a) => {
      const s = String(a);
      const short = s.length > 160 ? s.slice(0, 157) + "…" : s;
      return /\s|"/.test(short) ? JSON.stringify(short) : short;
    });
    emit({ t: "cmd", cmd: [tool.bin, ...shownArgs].join(" ") });
    if (!model) emit({ t: "out", d: "· model: TOOL DEFAULT (no --model/-m flag — " + toolId + "'s own config decides)\n" });
    // detached → own process group, so a stop kills the tool AND its children
    const child = spawn(tool.bin, args, { cwd: W, env: childEnv, stdio: ["ignore", "pipe", "pipe"], detached: true });
    runEntry.kill = () => { stopRequested = true; killTree(child); };
    child.stdout.on("data", onStdout);
    child.stderr.on("data", (d) => emit({ t: "out", d: d.toString() }));
    child.on("error", (e) => resultCommit(1, "failed", "spawn", String(e.message || e)));
    child.on("exit", () => { if (stopRequested) resultCommit(1, "stopped", "stopped", "stopped by user"); });
    child.on("close", (code) => {
      if (stopRequested) return resultCommit(code || 1, "stopped", "stopped", "stopped by user");
      if (code) return resultCommit(code, "failed", "exit", "tool exited with code " + code);
      if (st.toolError) return resultCommit(1, "failed", "tool-error", st.toolError);
      runShell(0);
    });
  });
}


// ── chat: one turn of conversation with the task's agent ────────────────────
// The agent a chat turn defaults to: whatever this task last ran with. The last
// chat turn wins (so an agent picked mid-conversation sticks), then the saved
// pick of the most recently run stage, then that run's own tool/model. Empty
// means "decide from what's installed" — resolveRunnableTool's job.
export function chatRouting(root, pipeline, task) {
  let meta;
  try { meta = JSON.parse(readTaskField(root, pipeline, task, rel.taskMeta) || "{}"); } catch (e) { return {}; }
  const turns = ((meta.chat || {}).turns) || [];
  if (turns.length) { const t = turns[turns.length - 1]; return { tool: t.tool || "", model: t.model || "" }; }
  let best = null;
  for (const sid of Object.keys(meta.tracking || {})) {
    for (const r of ((meta.tracking[sid] || {}).runs || [])) {
      if (!r.startedAt) continue;
      if (!best || String(r.startedAt) > String(best.startedAt)) best = { r, sid };
    }
  }
  if (!best) return {};
  const routed = (meta.routing || {})[best.sid] || {};
  return { tool: routed.tool || best.r.tool || "", model: routed.model || best.r.model || "" };
}

// Every output file the task's stages have produced, newest run last — the list
// is handed to the chat agent so "the spec you wrote" resolves to a real path
// without the person having to name it.
function stageOutputFiles(meta) {
  const seen = new Set();
  for (const sid of Object.keys(meta.tracking || {}))
    for (const r of ((meta.tracking[sid] || {}).runs || []))
      for (const f of (r.files || [])) seen.add(f);
  return [...seen].slice(0, 40);
}

// One turn's block in the task's chat/thread.md — the human-readable half of the
// record, exactly the spirit of a stage's prompts.md: what survives in git and
// what a person greps.
function appendThread(W, pipeline, td, taskTitle, turn) {
  const f = path.join(W, rel.chatThread(pipeline, td));
  fs.mkdirSync(path.dirname(f), { recursive: true });
  const block = `## ${turn.at} · turn ${turn.seq} · ${turn.tool}${turn.model ? " · " + turn.model : ""}\n\n`
    + `**You:** ${turn.message}\n\n`
    + `**Agent:** ${turn.answer || "_(no answer text captured)_"}\n\n`;
  if (!fs.existsSync(f))
    fs.writeFileSync(f, `# Chat — ${taskTitle || safeRef(pipeline)}\n\nOne block per turn, oldest first. Each turn ran the task's agent in the task's\nworktree and landed its own commit. The same text is in the \`chat.turns\`\nrecords in metadata.json and in each turn's commit message.\n\n` + block);
  else fs.appendFileSync(f, block);
}

// Run ONE chat turn. A turn is a first-class unit of work — same CLI agent, same
// worktree, same branch, its own commit — but it is NOT a stage: no soft reset,
// no outputs/ scaffold, no prompts.md, no tracking[stage] write. The stage
// timeline keeps reading as the clean sequence of stages it is; chat turns are
// extra commits after (or between) them.
// Events are the stage runner's: {t:"meta"} {t:"out",d} {t:"cmd"} {t:"commit"}
// {t:"end",…}, so the app attaches to a turn with the machinery it already has.
export function runChatTurn(root, body, emit) {
  return new Promise((resolve) => {
    let ended = false;
    let runKey = null;
    let outTail = "";
    let log = "";
    const listeners = new Set();
    const rawEmit = emit;
    emit = (ev) => {
      if (ev.t === "out" && typeof ev.d === "string") outTail = (outTail + ev.d).slice(-4000);
      log = (log + runText(ev)).slice(-LOG_CAP);
      rawEmit(ev);
      for (const l of listeners) { try { l(ev); } catch (e) { /* a dead attach must not break the turn */ } }
    };
    const end = (obj) => {
      if (ended) return; ended = true;
      if (runKey) { const r = ACTIVE_RUNS.get(runKey); ACTIVE_RUNS.delete(runKey); if (r) rememberRun(r, obj); }
      emit({ t: "end", ...obj }); listeners.clear(); resolve(obj);
    };

    const { pipeline, task, message, taskTitle, workingDir = "." } = body || {};
    const text = String(message == null ? "" : message).trim();
    if (!text) return end({ exit: 1, status: "failed", errorKind: "empty", error: "type a message first" });
    const bad = validRef(pipeline, "pipeline") || validRef(task, "task");
    if (bad) return end({ exit: 1, errorKind: "bad-ref", error: bad });

    const saved = chatRouting(root, pipeline, task);
    const picked = resolveRunnableTool((body && body.tool) || saved.tool);
    if (picked.error) return end({ exit: 1, errorKind: picked.error.startsWith("unknown") ? "unknown-tool" : "no-tool", error: picked.error });
    const tool = picked.tool;
    const toolId = picked.toolId;
    if (picked.fellBackFrom) emit({ t: "out", d: "· " + picked.fellBackFrom + " not installed — falling back to " + toolId + "\n" });
    const model = (body && body.model) || (saved.tool === toolId ? saved.model : "") || process.env["BRIDZA_" + String(toolId).toUpperCase() + "_MODEL"] || "";

    // the plan gate applies to chat exactly as to a stage: a task wired behind
    // others can't be worked on at all yet, by any route
    const blocked = blockedByPlan(root, pipeline, task);
    if (blocked) return end({ exit: 1, status: "blocked", errorKind: "plan-gate", error: blocked });
    // one live run per task — a chat turn takes the same slot a stage does
    for (const r of ACTIVE_RUNS.values()) {
      if (r.pipeline === safeRef(pipeline) && r.task === safeRef(task))
        return end({ exit: 1, status: "busy", errorKind: "busy",
          error: r.stage === CHAT_STAGE ? "a chat turn for this task is still running" : (r.stage + " is running — you can send as soon as it finishes") });
    }

    let wt;
    try { wt = ensureTaskWorktree(root, pipeline, task, { workingDir }); }
    catch (e) { return end({ exit: 1, errorKind: "git", error: firstLine(e) }); }
    if (!wt.ok) return end({ exit: 1, errorKind: "git", error: wt.error });
    const W = wt.worktree;
    const td = taskDirOn(W, pipeline, task);
    const meta0 = readTaskMeta(W, pipeline, task);
    if (meta0.finalized)
      return end({ exit: 1, status: "finalized", errorKind: "finalized", error: "this task is finalized — reopen a stage or create a follow-up task to keep working" });

    runKey = safeRef(pipeline) + "/" + safeRef(task) + "/" + CHAT_STAGE + "#" + Date.now();
    const runEntry = { root: path.resolve(root), pipeline: safeRef(pipeline), task: safeRef(task), stage: CHAT_STAGE, tool: toolId,
      startedAt: nowISO(), kill: null, wallSeconds: 0, log: () => log, listeners };
    ACTIVE_RUNS.set(runKey, runEntry);
    emit({ t: "meta", branch: wt.branch, worktree: W, pipeline: safeRef(pipeline), task: safeRef(task), stage: CHAT_STAGE });

    let stopRequested = false;
    const st = { sessionId: null, toolError: null };
    const startMs = Date.now();

    // What the agent SAID, as opposed to what it did: the runner's out-stream
    // carries both the assistant's prose and the tool-activity markers, and only
    // the prose belongs in the turn's answer. One rule (isToolChatter), shared
    // with the app's activity line. Buffered by line — a chunk can split one.
    let answer = "", pendingLine = "";
    const absorb = (d) => {
      pendingLine += d;
      let nl;
      while ((nl = pendingLine.indexOf("\n")) >= 0) {
        const line = pendingLine.slice(0, nl); pendingLine = pendingLine.slice(nl + 1);
        if (!isToolChatter(line)) answer += line + "\n";
      }
    };
    const finalAnswer = () => {
      if (pendingLine && !isToolChatter(pendingLine)) answer += pendingLine;
      pendingLine = "";
      return answer.trim().slice(0, 8000);
    };
    const chatEmit = (ev) => { if (ev.t === "out" && typeof ev.d === "string") absorb(ev.d); emit(ev); };

    let turnDone = false;
    const turnCommit = (exit, status, errorKind, error) => {
      if (turnDone || ended) return;
      turnDone = true;
      // same rule as a stage: only a completed turn earns a commit. A failed or
      // stopped turn is surfaced live and kept in the run registry (so a reattach
      // still shows it), but nothing is written to the branch — and its untracked
      // partial output is scrubbed so it can't leak into the next commit.
      if (status !== "done") {
        try { git(W, ["clean", "-fd"]); } catch (e) { /* best-effort scrub */ }
        return end({ exit, status, errorKind, error, branch: wt.branch, resultCommit: null, files: [], sessionId: st.sessionId, answer: finalAnswer(), turn: null });
      }
      try {
        git(W, ["add", "-A"]);
        const metaRel = rel.taskMeta(pipeline, td);
        const threadRel = rel.chatThread(pipeline, td);
        const staged = git(W, ["diff", "--cached", "--name-only"]).trim();
        // the agent's real changes — the turn's own bookkeeping isn't one of them
        const files = staged ? staged.split("\n").filter((f) => f !== metaRel && f !== threadRel && !f.endsWith("/README.md") && !f.endsWith(".gitkeep")) : [];
        const meta = readTaskMeta(W, pipeline, task);
        if (!meta.chat || typeof meta.chat !== "object") meta.chat = { turns: [] };
        if (!Array.isArray(meta.chat.turns)) meta.chat.turns = [];
        const turn = {
          seq: meta.chat.turns.length + 1, at: nowISO(), tool: toolId, model: model || null,
          message: text, answer: finalAnswer(), status, exit, files, commit: null,
          sessionId: st.sessionId, seconds: Math.round((Date.now() - startMs) / 1000), error: null,
        };
        meta.chat.turns.push(turn);
        writeTaskMeta(W, pipeline, task, meta);
        appendThread(W, pipeline, td, meta.title || taskTitle, turn);
        const lines = [
          `bridza(${safeRef(pipeline)}/${safeRef(task)}/chat): turn ${turn.seq} · ${toolId} · exit ${exit}`
            + (files.length ? ` · ${files.length} file${files.length === 1 ? "" : "s"}` : ""),
          "", `Task: ${meta.title || taskTitle || safeRef(task)}`, `Tool: ${toolId}${model ? " · " + model : ""}`,
        ];
        if (st.sessionId) lines.push(`session: ${st.sessionId}`);
        lines.push("", "Message:", text.slice(0, 2000));
        lines.push("", files.length ? `Files (${files.length}): ${files.slice(0, 12).join(", ")}${files.length > 12 ? ", …" : ""}` : "No file changes");
        const c = commitWorktree(W, lines.join("\n"));
        if (c.committed) emit({ t: "commit", phase: "chat", sha: c.sha });
        // a turn that minted a session id stores it under the same (task, tool)
        // key a stage uses, so a later stage run continues from the chat
        if (reuse && st.sessionId) setTaskSession(root, pipeline, task, toolId, { id: st.sessionId, model: sessionModel });
        end({ exit, status, branch: wt.branch, resultCommit: c.sha || null, files, sessionId: st.sessionId,
          answer: turn.answer, turn: { ...turn, commit: c.sha || null } });
      } catch (e) {
        end({ exit: exit || 1, status: "failed", errorKind: "git", error: "chat commit failed: " + firstLine(e), branch: wt.branch, answer: finalAnswer(), turn: null });
      }
    };

    // ---- the prompt: the message, with just enough of the task around it -----
    const brief = (readTaskField(root, pipeline, task, rel.taskContext) || "").trim();
    const outs = stageOutputFiles(meta0);
    const focus = focusedContext(root, pipeline, task);
    const fullPrompt = [
      (meta0.title || taskTitle) ? "Task: " + (meta0.title || taskTitle) : "",
      brief ? "## The task's brief\n\n" + brief : "",
      outs.length ? "## Files the earlier stages produced on this branch\n\n" + outs.map((f) => "- " + f).join("\n") : "",
      focus,
      "## The message\n\n" + text,
    ].filter(Boolean).join("\n\n");

    // session reuse (opt-in per task, same switch the stages use): resuming means
    // "the button you just changed" resolves without re-explaining it. A turn
    // never silently turns reuse on.
    let session = null;
    const reuse = !!tool.sessionIdSource && !!meta0.reuseSession;
    const sessionModel = model || "";
    if (reuse) {
      const prev = getTaskSession(root, pipeline, task, toolId);
      if (prev && prev.id && (prev.model || "") === sessionModel) {
        session = { id: prev.id, mode: "resume" };
        if (tool.sessionIdSource === "client") st.sessionId = prev.id;
      } else if (tool.sessionIdSource === "client") {
        st.sessionId = randomUUID();
        session = { id: st.sessionId, mode: "start" };
      }
      emit({ t: "out", d: "· session reuse ON — " + (session ? session.mode + " " + session.id : "new " + toolId + " session") + "\n" });
    }

    const args = tool.args({ prompt: fullPrompt, system: CHAT_SYSTEM_PROMPT, model, session });
    const shownArgs = args.map((a) => {
      const x = String(a);
      const short = x.length > 160 ? x.slice(0, 157) + "…" : x;
      return /\s|"/.test(short) ? JSON.stringify(short) : short;
    });
    emit({ t: "cmd", cmd: [tool.bin, ...shownArgs].join(" ") });
    const onStdout = toolStdoutReader(tool, toolId, chatEmit, st);
    // detached → own process group, so a stop kills the tool AND its children
    const child = spawn(tool.bin, args, { cwd: W, env: { ...process.env, PWD: W }, stdio: ["ignore", "pipe", "pipe"], detached: true });
    runEntry.kill = () => { stopRequested = true; killTree(child); };
    child.stdout.on("data", onStdout);
    child.stderr.on("data", (d) => chatEmit({ t: "out", d: d.toString() }));
    child.on("error", (e) => turnCommit(1, "failed", "spawn", String((e && e.message) || e)));
    child.on("exit", () => { if (stopRequested) turnCommit(1, "stopped", "stopped", "stopped by user"); });
    child.on("close", (code) => {
      if (stopRequested) return turnCommit(code || 1, "stopped", "stopped", "stopped by user");
      if (code) return turnCommit(code, "failed", "exit", "the agent exited with code " + code);
      if (st.toolError) return turnCommit(1, "failed", "tool-error", st.toolError);
      turnCommit(0, "done");
    });
  });
}

// ── run + carry on: the auto-advance chain lives in the SERVER ──────────────
// `body.advance` is the ordered list of run bodies for the stages after this
// one (the client assembles them exactly like Automate). When this stage ends
// `done`, the chain starts here and keeps going whether or not the page that
// pressed ▸ Run is still open — a refresh mid-run no longer stalls the task.
// The end event of the stage carries `advancing: <n>` so the UI can say so.
export async function runStageAndAdvance(root, body, emit) {
  const { advance, ...own } = body || {};
  const chain = Array.isArray(advance) ? advance.filter((s) => s && s.stage) : [];
  const res = await runStage(root, own, chain.length ? (ev) => emit(ev.t === "end" && ev.status === "done" ? { ...ev, advancing: chain.length } : ev) : emit);
  if (chain.length && res.status === "done" && res.exit === 0)
    automateTask(root, { stages: chain }, () => { }).catch(() => { /* each stage's own end is on record */ });
  return res;
}

// ── automate: run every stage of a task back-to-back ────────────────────────
// `body.stages` is an ORDERED array of run/stage bodies (the client assembles
// each stage's prompt/system/tool). Each stage runs only if the previous one
// finished `done`/exit 0 — a failure stops the chain and reports where. Inner
// stage events are forwarded (tagged `_stage`); the chain emits its own
// {t:"automate"} progress events plus a single final {t:"end", automate:true}.
export async function automateTask(root, body, emit) {
  const stages = Array.isArray(body && body.stages) ? body.stages : [];
  if (!stages.length) { emit({ t: "end", automate: true, exit: 1, error: "no stages to run" }); return { ok: false, results: [] }; }
  emit({ t: "automate", phase: "start", count: stages.length });
  const results = [];
  for (let i = 0; i < stages.length; i++) {
    const s = stages[i] || {};
    const st = safeRef(s.stage);
    // RESUME, never restart: the truth about what's done is the branch tip at
    // THIS moment, not the client's snapshot (which can be stale — a stage that
    // just finished, another window, a reopened task). Skip completed stages.
    try {
      const wt = ensureTaskWorktree(root, s.pipeline, s.task);
      if (wt.ok) {
        const meta = readTaskMeta(wt.worktree, s.pipeline, s.task);
        if ((((meta.tracking || {})[st]) || {}).status === "done") {
          emit({ t: "automate", phase: "skip", index: i, count: stages.length, stage: st, name: s.stageName || st });
          results.push({ stage: st, status: "done", exit: 0, skipped: true, sessionId: null, resultCommit: null });
          continue;
        }
      }
    } catch (e) { /* can't read → just run the stage normally */ }
    emit({ t: "automate", phase: "stage", index: i, count: stages.length, stage: st, name: s.stageName || st });
    const res = await runStage(root, s, (ev) => { if (ev.t !== "end") emit({ ...ev, _stage: st }); });
    results.push({ stage: st, status: res.status, exit: res.exit, sessionId: res.sessionId || null, resultCommit: res.resultCommit || null });
    emit({ t: "automate", phase: "stage-done", index: i, stage: st, status: res.status, exit: res.exit, sessionId: res.sessionId || null });
    if (res.status !== "done" || res.exit !== 0) {
      emit({ t: "end", automate: true, exit: res.exit || 1, stoppedAt: st, error: res.error || ("stage " + st + " failed"), results });
      return { ok: false, results };
    }
  }
  emit({ t: "end", automate: true, exit: 0, results });
  return { ok: true, results };
}

// ── web terminal: run a shell command where the work lives ──────────────────
// Streams a single command's output (NDJSON events like a stage run). cwd is
// the task's worktree when pipeline+task are given (created on demand — so you
// can build/test the branch directly), else the repo root. The caller gets a
// kill handle; the HTTP layer wires it to client disconnect, so closing the
// panel (or ⌃C in it) stops the process.
export function termRun(root, { pipeline, task, cmd } = {}, emit) {
  const c = String(cmd || "").trim();
  if (!c) { emit({ t: "end", exit: 0 }); return { kill() { }, done: Promise.resolve() }; }
  let cwd = root;
  if (pipeline && task) {
    const wt = ensureTaskWorktree(root, pipeline, task);
    if (!wt.ok) { emit({ t: "end", exit: 1, error: wt.error }); return { kill() { }, done: Promise.resolve() }; }
    cwd = wt.worktree;
  }
  emit({ t: "cwd", dir: cwd });
  // detached = own process GROUP, so kill(-pid) reaps the whole tree — killing
  // just `sh` would orphan whatever it spawned (sleep, builds, opencode…).
  const child = spawn("sh", ["-c", c], { cwd, env: { ...process.env, PWD: cwd }, stdio: ["ignore", "pipe", "pipe"], detached: true });
  const done = new Promise((resolve) => {
    let ended = false;
    const end = (obj) => { if (ended) return; ended = true; emit({ t: "end", ...obj }); resolve(); };
    child.stdout.on("data", (d) => emit({ t: "out", d: d.toString() }));
    child.stderr.on("data", (d) => emit({ t: "out", d: d.toString() }));
    child.on("error", (e) => end({ exit: 1, error: String((e && e.message) || e) }));
    child.on("close", (code, signal) => end({ exit: code == null ? 1 : code, signal: signal || undefined }));
  });
  const kill = () => {
    try { process.kill(-child.pid, "SIGTERM"); }
    catch (e) { try { child.kill("SIGTERM"); } catch (e2) { /* already gone */ } }
  };
  return { kill, done };
}

// ── reopen: roll the task branch BACK to before a stage ─────────────────────
// Going back to a stage removes that stage's commit and every later one: the
// branch is HARD-reset to the last still-valid commit, so HEAD, the metadata
// and the files all match the moment before the stage first ran. The dropped
// stages' outputs, run records and prompts go with their commits — that's the
// point of the rollback. Works after every stage is done (un-finalized state
// is what the older commit already carries).
export function reopenStage(root, pipeline, task, stage) {
  const bad = validRef(pipeline, "pipeline") || validRef(task, "task") || validRef(stage, "stage");
  if (bad) return { ok: false, error: bad };
  const wt = ensureTaskWorktree(root, pipeline, task);
  if (!wt.ok) return wt;
  const W = wt.worktree;
  const sid = safeRef(stage);
  const meta = readTaskMeta(W, pipeline, task);
  const order = stageOrderOf(meta);
  if (!order.includes(sid)) return { ok: false, error: "unknown stage " + sid };
  const target = lastValidCommitBefore(W, order, sid);
  if (!target) return { ok: false, error: "no valid commit to roll back to" };
  const head = git(W, ["rev-parse", "HEAD"]).trim();
  const removed = head === target ? 0 : parseInt(git(W, ["rev-list", "--count", target + ".." + head]).trim(), 10) || 0;
  if (removed) git(W, ["reset", "--hard", target]);
  const reset = order.slice(order.indexOf(sid));
  clearTaskSessions(root, pipeline, task);   // discarded stages must not linger in a reused session
  return { ok: true, branch: wt.branch, reset, removed, head: target };
}

// Change a task's stage FLOW (and/or its type and target branch) after creation.
// Switching flow is destructive — a different flow has different stages — so per
// the product decision the task's progress is DISCARDED: the branch is hard-reset
// to before the first stage (dropping every stage commit) and the metadata is
// rewritten with the new flow's stages + empty tracking. A type/target-only change
// touches no commits. The caller resolves the flow's stage ids + name from the
// pipeline def; here we just apply it on the branch (the tip readTaskMeta trusts).
export function retargetTask(root, pipeline, task, { flow, flowName, stages, type, target } = {}) {
  const bad = validRef(pipeline, "pipeline") || validRef(task, "task");
  if (bad) return { ok: false, error: bad };
  const wt = ensureTaskWorktree(root, pipeline, task);
  if (!wt.ok) return wt;
  const W = wt.worktree;
  const meta = readTaskMeta(W, pipeline, task);
  if (meta.finalized) return { ok: false, error: "task is finalized — can't change its flow or target" };
  if (target != null) {
    const targetName = String(target).trim();
    const badTarget = validRef(targetName, "target");
    if (badTarget) return { ok: false, error: badTarget };
    if (!branchExists(root, targetName)) return { ok: false, error: "target branch " + targetName + " does not exist" };
  }
  const flowChanged = !!flow && flow !== meta.flow;
  if (flowChanged && (!Array.isArray(stages) || !stages.length)) return { ok: false, error: "the new flow has no stages" };
  let removed = 0;
  if (flowChanged) {
    const order = stageOrderOf(meta);
    if (order.length) {
      const target = lastValidCommitBefore(W, order, order[0]);   // the commit before ANY stage ran
      const head = git(W, ["rev-parse", "HEAD"]).trim();
      if (target && head !== target) { removed = parseInt(git(W, ["rev-list", "--count", target + ".." + head]).trim(), 10) || 0; git(W, ["reset", "--hard", target]); }
    }
  }
  // re-read AFTER the reset (it restored the pre-stage metadata), then apply.
  const m = readTaskMeta(W, pipeline, task);
  if (flowChanged) { m.flow = safeRef(flow); m.template = ""; m.stages = stages.map(safeRef); m.tracking = {}; m.status = "in-progress"; m.finalized = false; clearTaskSessions(root, pipeline, task); }
  if (type != null) m.type = String(type);
  if (target != null) m.target = String(target).trim();
  writeTaskMeta(W, pipeline, task, m);
  const tag = safeRef(pipeline) + "/" + safeRef(task);
  const msg = flowChanged
    ? `bridza: retarget ${tag} → flow "${flowName || flow}" (progress discarded${removed ? `, ${removed} stage commit${removed === 1 ? "" : "s"} dropped` : ""})`
    : (target != null && type != null)
      ? `bridza: set target "${m.target}" + type "${type}" on ${tag}`
      : target != null ? `bridza: retarget ${tag} → ${m.target}` : `bridza: set type "${type}" on ${tag}`;
  const c = commitWorktree(W, msg);
  return { ok: true, branch: wt.branch, flow: m.flow, type: m.type, target: m.target, stages: m.stages, removed, committed: c.committed };
}

// Toggle opt-in LLM session reuse for a task. Turning it OFF also drops any
// stored session ids so a later re-enable starts clean.
export function setTaskReuse(root, pipeline, task, on) {
  const bad = validRef(pipeline, "pipeline") || validRef(task, "task");
  if (bad) return { ok: false, error: bad };
  const wt = ensureTaskWorktree(root, pipeline, task);
  if (!wt.ok) return wt;
  const W = wt.worktree;
  const m = readTaskMeta(W, pipeline, task);
  m.reuseSession = !!on;
  writeTaskMeta(W, pipeline, task, m);
  if (!on) clearTaskSessions(root, pipeline, task);
  const c = commitWorktree(W, `bridza: ${on ? "enable" : "disable"} LLM session reuse on ${safeRef(pipeline)}/${safeRef(task)}`);
  return { ok: true, reuseSession: !!on, committed: c.committed };
}

// ── per-stage agent routing ──────────────────────────────────────────────────
// The agent (and model) picked for a stage is saved ON THE TASK, keyed by stage,
// in metadata.routing — so the choice outlives the window that made it: another
// window, auto-advance, or a run the server carries on alone all resolve it.
// An empty model means "the tool's own default", exactly as in the picker.

// The saved pick, read from the branch tip (where runs commit it).
export function stageRouting(root, pipeline, task, stage) {
  let meta;
  try { meta = JSON.parse(readTaskField(root, pipeline, task, rel.taskMeta)); } catch (e) { return {}; }
  const r = meta && meta.routing && meta.routing[safeRef(stage)];
  return r && typeof r === "object" ? { tool: r.tool || "", model: r.model || "" } : {};
}

// Save the pick at PICK time, so a stage chosen but never run still remembers.
export function setStageRouting(root, pipeline, task, stage, { tool, model } = {}) {
  const bad = validRef(pipeline, "pipeline") || validRef(task, "task") || validRef(stage, "stage");
  if (bad) return { ok: false, error: bad };
  const wt = ensureTaskWorktree(root, pipeline, task);
  if (!wt.ok) return wt;
  const W = wt.worktree;
  const m = readTaskMeta(W, pipeline, task);
  if (!m.routing || typeof m.routing !== "object") m.routing = {};
  const sid = safeRef(stage);
  const entry = { tool: String(tool || ""), model: String(model || "").trim() };
  m.routing[sid] = entry;
  writeTaskMeta(W, pipeline, task, m);
  const c = commitWorktree(W, `bridza: ${safeRef(pipeline)}/${safeRef(task)} · ${sid} runs on ${entry.tool || "the stage default"}${entry.model ? " · " + entry.model : ""}`);
  return { ok: true, routing: m.routing, committed: c.committed };
}

// Task archive state is board-level, not branch-level: see setTaskArchived in
// bridza-store.js, which commits it to .bridza/refs.json at the repo root so it
// syncs between devices (a task's bridza/* branch never leaves its machine).

// ── finalize: merge the task branch into its target branch ──────────────────

// style: "squash" (default) | "rebase" | "merge". When `into` is the branch the
// user has checked out in the main repo, the merge happens there (finalize is
// an explicit user action — landing the work is the point). Otherwise it runs
// in a throwaway worktree so the user's checkout is untouched.
// Ask opencode (fallback claude) to write a one-line commit message from a
// worktree's pending diff. Returns null if no tool / it fails (caller defaults).
function aiCommitMessage(wt) {
  let diff;
  try { diff = git(wt, ["diff", "--cached"]); } catch (e) { return null; }   // staged: includes new files
  if (!diff.trim()) return null;
  if (diff.length > 8000) diff = diff.slice(0, 8000) + "\n…(truncated)";
  const prompt = "Write ONLY a single concise git commit message line (max 72 chars, imperative mood) summarizing this diff. No quotes, no body, no preamble:\n\n" + diff;
  for (const id of ["opencode", "claude"]) {
    const tool = resolveTool(id);
    if (!tool) continue;
    try {
      const out = execFileSync(tool.bin, tool.args({ prompt, system: "", model: "" }), { cwd: wt, encoding: "utf8", timeout: 90000, stdio: ["ignore", "pipe", "pipe"] });
      const line = out.split("\n").map((s) => s.trim()).filter(Boolean).pop();
      if (line) return line.replace(/^["'`]+|["'`]+$/g, "").slice(0, 100);
    } catch (e) { /* try next tool */ }
  }
  return null;
}

export function finalizeTask(root, pipeline, task, { style = "squash", into, resolveMain, mainCommitMessage } = {}) {
  const branch = taskBranchName(pipeline, task);
  if (!isGitRepo(root)) return { ok: false, error: "not a git repository" };
  if (!branchExists(root, branch)) return { ok: false, error: "task branch does not exist — run a stage first" };
  const target = into || taskTarget(root, pipeline, task);
  if (!branchExists(root, target)) return { ok: false, error: "target branch " + target + " does not exist" };
  const ident = ["-c", "user.name=bridza", "-c", "user.email=bridza@local"];

  // 1) commit any uncommitted work in the task's worktree (the user's debugging
  //    edits) to the branch, with a message opencode writes from the diff.
  let autocommit = null;
  const twt = taskWorktree(root, pipeline, task);
  try {
    if (fs.existsSync(path.join(twt, ".git")) && git(twt, ["status", "--porcelain"]).trim()) {
      git(twt, ["add", "-A"]);                                          // stage (incl. new files) so the message diff is complete
      const msg = aiCommitMessage(twt) || "bridza: commit pending changes before finalize";
      git(twt, [...ident, "commit", "-m", msg]);
      autocommit = { committed: true, message: msg };
    }
  } catch (e) { /* if autocommit fails, still try to merge what's committed */ }

  // 2) a conflict can already be pending from an earlier finalize attempt —
  //    NEVER trample a half-finished merge. Re-surface the open conflict (the UI
  //    re-opens its dialog), or land a resolved out-of-place one instead of
  //    destroying the worktree that holds it.
  const inPlace = currentBranch(root) === target;
  const pending = pendingConflict(root, target);
  if (pending && pending.owner && pending.owner !== safeRef(pipeline) + "/" + safeRef(task))
    return { ok: false, error: `a merge of ${pending.owner} into ${pending.target} is paused with conflicts — finish or abort it from that task first`, autocommit };
  // a merge paused into a different target is only ever finished or aborted
  // explicitly — never landed as a side effect of finalizing somewhere else
  if (pending && (pending.files.length || pending.target !== target))
    return { ok: false, conflict: true, target: pending.target, style, files: pending.files, dir: pending.dir, autocommit };
  if (pending)
    return { ...finishConflict(root, { dir: pending.dir, pipeline, task, target, message: mainCommitMessage }), autocommit };

  // 3) resolve a dirty target checkout (the in-place merge target). Instead of
  //    erroring, tell the UI to show a diff dialog; it re-calls with resolveMain
  //    = "stash" or "commit" (optionally a message — else opencode writes one).
  let mainResolved = null;
  if (inPlace && !isClean(root)) {
    if (resolveMain === "stash") {
      try { git(root, ["stash", "push", "-u", "-m", "bridza: stashed before finalize"]); mainResolved = { action: "stash" }; }
      catch (e) { return { ok: false, error: "stash failed: " + firstLine(e), autocommit }; }
    } else if (resolveMain === "commit") {
      try {
        git(root, ["add", "-A"]);
        const msg = (mainCommitMessage && String(mainCommitMessage).trim()) || aiCommitMessage(root) || "bridza: commit before finalize";
        git(root, [...ident, "commit", "-m", msg]);
        mainResolved = { action: "commit", message: msg };
      } catch (e) { return { ok: false, error: "commit failed: " + firstLine(e), autocommit }; }
    } else {
      return { ok: false, needsResolve: true, target, autocommit };
    }
  }

  // 4) merge the branch into the target.
  let mwt = root, cleanup = null;
  try {
    if (!inPlace) {
      mwt = path.join(worktreeBase(root), "_finalize");
      fs.mkdirSync(path.dirname(mwt), { recursive: true });
      if (fs.existsSync(mwt)) { try { git(root, ["worktree", "remove", "--force", mwt]); } catch (e) { fs.rmSync(mwt, { recursive: true, force: true }); } }
      git(root, ["worktree", "add", mwt, target]);
      cleanup = () => { try { git(root, ["worktree", "remove", "--force", mwt]); } catch (e) { /* */ } };
    }
    // a descriptive merge subject: who this task IS (#ref + title), not just ids
    const key = safeRef(pipeline) + "/" + safeRef(task);
    let title = "", refNum = null;
    try { const m = JSON.parse(git(root, ["show", branch + ":" + rel.taskMeta(pipeline, taskDirAt(root, branch, pipeline, task))])); if (m.title && m.title !== safeRef(task)) title = m.title; } catch (e) { /* no metadata */ }
    try { refNum = (JSON.parse(fs.readFileSync(path.join(root, DATA_DIR, "refs.json"), "utf8")).refs || {})[key] || null; } catch (e) { /* no refs yet */ }
    const msg = [
      `bridza: finalize ${key}${refNum ? ` · #${refNum}` : ""}${title ? ` "${title.slice(0, 50)}"` : ""} → ${target}`,
      "",
      `Merges task branch ${branch} into ${target} (${style}).`,
    ].join("\n");
    if (style === "squash") {
      git(mwt, ["merge", "--squash", branch]);
      if (git(mwt, ["diff", "--cached", "--name-only"]).trim())
        git(mwt, [...ident, "commit", "-m", msg]);
    } else if (style === "rebase") {
      git(mwt, [...ident, "rebase", target, branch]);
      git(mwt, ["merge", "--ff-only", branch]);
    } else {
      git(mwt, [...ident, "merge", "--no-ff", "-m", msg, branch]);
    }
    const head = git(mwt, ["rev-parse", target]).trim();
    if (cleanup) cleanup();
    return { ok: true, target, style, head, autocommit, mainResolved };
  } catch (e) {
    const files = conflictedFiles(mwt);
    if (files.length) {
      // A merge conflict — and it's a THIRD outcome, not a generic failure. Keep
      // the merge right where git left it (the repo's checkout in-place, or the
      // `_finalize` worktree out-of-place) and hand the app the conflicted file
      // list + the directory to open. NEVER `cleanup()` here — that worktree is
      // the ONLY copy of the conflict.
      setConflictOwner(root, safeRef(pipeline) + "/" + safeRef(task));
      return { ok: false, conflict: true, target, style, files, dir: mwt, autocommit, mainResolved };
    }
    if (cleanup) cleanup();
    return { ok: false, error: firstLine(e), autocommit, mainResolved };
  }
}

// Finish a paused merge after the conflict is resolved (in VS Code, or by the
// user closing the markers by hand): stage everything, commit the resolution,
// and — when the merge ran in the disposable `_finalize` worktree — tear that
// worktree down now that the finished result is safely on the target branch.
// Refuses to run while files are still unmerged, and when there's nothing to
// commit (a clean tree isn't a resolved merge).
export function finishConflict(root, { dir, pipeline, task, target, message } = {}) {
  const mwt = dir && fs.existsSync(dir) ? path.resolve(dir) : null;
  if (!mwt) return { ok: false, error: "no conflict directory given" };
  const other = ownedByOther(root, pipeline, task);
  if (other) return { ok: false, error: `that paused merge belongs to ${other} — finish it from that task` };
  const files = conflictedFiles(mwt);
  if (files.length) return { ok: false, stillConflicting: true, files, error: files.length + " file(s) still conflict — resolve them in the editor first" };
  let pendingChanges;
  try { pendingChanges = git(mwt, ["status", "--porcelain"]).trim(); } catch (e) { return { ok: false, error: "not a git checkout: " + firstLine(e) }; }
  if (!pendingChanges) return { ok: false, error: "nothing to finish — the merge has no pending changes" };
  const cb = currentBranch(mwt) || target;
  if (!cb) return { ok: false, error: "that folder isn't a branch checkout" };
  const ident = ["-c", "user.name=bridza", "-c", "user.email=bridza@local"];
  try {
    git(mwt, ["add", "-A"]);
    const msg = (message && String(message).trim()) || `bridza: resolve merge conflict → ${cb}`;
    git(mwt, [...ident, "commit", "-m", msg]);
    const head = git(mwt, ["rev-parse", cb]).trim();
    setConflictOwner(root, null);
    if (mwt !== path.resolve(root)) {
      try { git(root, ["worktree", "remove", "--force", mwt]); } catch (e) { fs.rmSync(mwt, { recursive: true, force: true }); }
      try { git(root, ["worktree", "prune"]); } catch (e) { /* */ }
    }
    return { ok: true, target: cb, head };
  } catch (e) { return { ok: false, error: firstLine(e) }; }
}

// Abandon a paused merge. In the repo's own checkout the conflict is aborted
// (real merges via `git merge --abort`, a rebase via `git rebase --abort`,
// else — squash merges write no MERGE_HEAD — a hard reset back to the clean
// pre-merge HEAD). Out-of-place, the disposable `_finalize` worktree that holds
// the conflict is simply deleted; the user's checkout is never touched.
export function abortConflict(root, { dir, pipeline, task } = {}) {
  if (!dir) return { ok: false, error: "no directory given" };
  const other = ownedByOther(root, pipeline, task);
  if (other) return { ok: false, error: `that paused merge belongs to ${other} — abort it from that task` };
  setConflictOwner(root, null);
  const mwt = path.resolve(String(dir));
  if (mwt !== path.resolve(root)) {
    try { git(root, ["worktree", "remove", "--force", mwt]); } catch (e) { fs.rmSync(mwt, { recursive: true, force: true }); }
    try { git(root, ["worktree", "prune"]); } catch (e) { /* */ }
    return { ok: true };
  }
  const abort = (args) => { try { git(root, args); return true; } catch (e) { return false; } };
  let gd = null;
  try { gd = git(root, ["rev-parse", "--git-dir"]).trim(); } catch (e) { /* */ }
  const inRebase = gd && (fs.existsSync(path.join(root, gd, "rebase-merge")) || fs.existsSync(path.join(root, gd, "rebase-apply")));
  if (inRebase && abort(["rebase", "--abort"])) return { ok: true, target: currentBranch(root) };
  if (abort(["merge", "--abort"])) return { ok: true, target: currentBranch(root) };
  try { git(root, ["reset", "--hard", "HEAD"]); return { ok: true, target: currentBranch(root) }; }
  catch (e) { return { ok: false, error: "couldn't abort the merge: " + firstLine(e) }; }
}

// Parse a unified `git diff` patch into files → hunks → lines (with old/new
// line numbers), so the UI can render a VS Code / lazygit-style diff.
export function parseDiff(patch) {
  const files = [];
  let f = null, h = null, oldNo = 0, newNo = 0;
  const push = () => { if (f) files.push(f); };
  for (const ln of (patch || "").split("\n")) {
    if (ln.startsWith("diff --git")) {
      push(); f = { path: "", add: 0, del: 0, binary: false, hunks: [] }; h = null;
      const m = ln.match(/^diff --git a\/(.+) b\/(.+)$/);
      if (m) f.path = m[2];
      continue;
    }
    if (!f) continue;
    if (ln.startsWith("Binary files")) { f.binary = true; continue; }
    if (ln.startsWith("--- ")) continue;
    if (ln.startsWith("+++ ")) { const m = ln.match(/^\+\+\+ b\/(.+)$/); if (m) f.path = m[1]; continue; }
    if (ln.startsWith("@@")) {
      const m = ln.match(/@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)/);
      oldNo = m ? +m[1] : 0; newNo = m ? +m[2] : 0;
      h = { header: (m && m[3].trim()) || "", lines: [] }; f.hunks.push(h);
      continue;
    }
    if (!h) continue;
    const t = ln[0];
    if (t === "+") { f.add++; h.lines.push({ t: "+", text: ln.slice(1), oldNo: null, newNo: newNo++ }); }
    else if (t === "-") { f.del++; h.lines.push({ t: "-", text: ln.slice(1), oldNo: oldNo++, newNo: null }); }
    else if (t === " ") { h.lines.push({ t: " ", text: ln.slice(1), oldNo: oldNo++, newNo: newNo++ }); }
    // "\ No newline at end of file" and others: ignore
  }
  push();
  return files;
}

// The diff a single commit introduced (against its parent) — the file changes a
// stage run produced. Read from the branch; never touches the working tree.
export function commitDiff(root, sha) {
  if (!isGitRepo(root)) return { ok: false, error: "not a git repository" };
  if (!sha || !/^[0-9a-fA-F]{4,40}$/.test(sha)) return { ok: false, error: "bad commit" };
  let patch, subject;
  try {
    subject = git(root, ["log", "-1", "--format=%s", sha]).trim();
    try { patch = git(root, ["diff", sha + "^", sha, "--no-color", "--unified=3"]); }
    catch (e) { patch = git(root, ["show", sha, "--no-color", "--format=", "--unified=3"]); }   // root commit
  } catch (e) { return { ok: false, error: "no such commit" }; }
  if (patch.length > 400000) patch = patch.slice(0, 400000) + "\n@@ … (diff truncated) @@\n";
  return { ok: true, sha, subject, files: parseDiff(patch) };
}

// The WHOLE task branch's changes in one place — the cumulative diff of the
// branch vs its TARGET (everything the task produced since it forked from the
// branch its work lands on), not commit-by-commit.
export function branchDiff(root, pipeline, task) {
  const branch = taskBranchName(pipeline, task);
  if (!isGitRepo(root)) return { ok: false, error: "not a git repository", files: [] };
  if (!branchExists(root, branch)) return { ok: false, error: "no task branch yet — run a stage first", files: [] };
  const base = taskTarget(root, pipeline, task);
  const range = branchExists(root, base) ? base + "..." + branch : branch;   // three-dot: changes since the merge-base
  let patch;
  try { patch = git(root, ["diff", range, "--no-color", "--unified=3"]); }
  catch (e) { return { ok: false, error: firstLine(e), files: [] }; }
  if (patch.length > 600000) patch = patch.slice(0, 600000) + "\n@@ … (diff truncated) @@\n";
  return { ok: true, branch, base, files: parseDiff(patch) };
}

// The uncommitted changes in a checkout (main's working tree), so the finalize
// dialog can show what's in the way and let the user stash or commit it.
export function workingDiff(root) {
  if (!isGitRepo(root)) return { ok: false, error: "not a git repository", files: [], untracked: [] };
  let patch = "";
  try { patch = git(root, ["diff", "HEAD", "--no-color", "--unified=3"]); } catch (e) { /* no HEAD / no diff */ }
  if (patch.length > 400000) patch = patch.slice(0, 400000) + "\n@@ … (diff truncated) @@\n";
  let untracked = [];
  try { untracked = git(root, ["ls-files", "--others", "--exclude-standard"]).trim().split("\n").filter(Boolean); } catch (e) { /* */ }
  const conflicts = conflictedFiles(root);
  let files = parseDiff(patch);
  if (conflicts.length) {
    // Unmerged entries diff as `diff --git c/<f> w/<f>` — a header parseDiff
    // can't attach a path to, so it would render a broken file entry full of
    // raw markers. Drop those and surface them as `conflicts` instead, so the
    // dialog can list them but can never show or commit markup garbage.
    files = files.filter((f) => f.path && !conflicts.includes(f.path));
  }
  return { ok: true, base: baseBranchName(root), files, untracked, conflicts };
}

// ── blast radius: reverse import-graph closure of the task's changed files ──
// gitGraph semantics: the blast radius of a change is every file that
// TRANSITIVELY IMPORTS a changed file — "what breaks if this changes", found by
// BFS along reverse import edges. distance 0 = changed (red), 1..n = impacted
// (orange, fading with distance), everything else = untouched (green).

const IMPORT_EXTS = new Set([".js", ".jsx", ".ts", ".tsx", ".mjs", ".cjs", ".dart", ".py", ".vue", ".svelte", ".css", ".scss"]);
const IMPORT_RES = [
  /\bimport\s+[^"'\n]*?["']([^"'\n]+)["']/g,                     // import x from "y" / import "y" / css @import "y"
  /\bexport\s+[^"'\n]*?\bfrom\s+["']([^"'\n]+)["']/g,            // export … from "y"
  /\brequire\s*\(\s*["']([^"'\n]+)["']\s*\)/g,                   // require("y")
  /(?:^|\n)\s*from\s+(\.[.\w/]*)\s+import\b/g,                   // python relative
];

export function extractImports(src) {
  const out = [];
  for (const re of IMPORT_RES) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(src))) out.push(m[1]);
  }
  return out;
}

// Resolve a RELATIVE import specifier to a real file in the repo (package
// imports are skipped — the blast radius is about this repo's own files).
const RESOLVE_SUFFIXES = ["", ".js", ".jsx", ".ts", ".tsx", ".mjs", ".cjs", ".dart", ".py", ".vue", ".svelte", ".css", ".scss",
  "/index.js", "/index.jsx", "/index.ts", "/index.tsx"];
export function resolveImport(fromFile, spec, fileSet) {
  if (!spec.startsWith("./") && !spec.startsWith("../") && !spec.startsWith(".")) return null;
  const base = path.posix.normalize(path.posix.join(path.posix.dirname(fromFile), spec.replace(/^\.$/, "./")));
  for (const suf of RESOLVE_SUFFIXES) {
    const cand = base + suf;
    if (fileSet.has(cand)) return cand;
    // python "from .x import" arrives dot-form: also try slash-form
    const py = base.replace(/\./g, "/") + suf;
    if (fileSet.has(py)) return py;
  }
  return null;
}

// Build reverse import edges (file → the files that import it) for a set of
// repo-relative source files. `read` returns a file's content ("" on failure).
export function buildReverseImportGraph(files, read) {
  const fileSet = new Set(files);
  const incoming = new Map();
  for (const f of files) {
    if (!IMPORT_EXTS.has(path.posix.extname(f))) continue;
    const src = read(f);
    if (!src) continue;
    for (const spec of extractImports(src)) {
      const dep = resolveImport(f, spec, fileSet);
      if (!dep || dep === f) continue;
      if (!incoming.has(dep)) incoming.set(dep, new Set());
      incoming.get(dep).add(f);
    }
  }
  return incoming;
}

// BFS along reverse edges from the changed files; each node visited once, so
// import cycles are safe. Returns Map<file, hop-distance>.
export function reverseClosure(incoming, seeds) {
  const dist = new Map();
  const queue = [];
  for (const s of seeds) if (!dist.has(s)) { dist.set(s, 0); queue.push(s); }
  while (queue.length) {
    const cur = queue.shift();
    const d = dist.get(cur);
    for (const n of incoming.get(cur) || []) {
      if (!dist.has(n)) { dist.set(n, d + 1); queue.push(n); }
    }
  }
  return dist;
}

export function blastRadius(root, pipeline, task) {
  const branch = taskBranchName(pipeline, task);
  if (!isGitRepo(root)) return { ok: false, error: "not a git repository" };
  if (!branchExists(root, branch)) return { ok: false, error: "no task branch yet", seeds: [], impacted: [] };
  const base = taskTarget(root, pipeline, task);
  const range = branchExists(root, base) ? base + "..." + branch : branch;
  // changed files with churn (seeds), bookkeeping excluded
  const numstat = git(root, ["diff", "--numstat", range]).trim();
  const seeds = [];
  for (const ln of numstat ? numstat.split("\n") : []) {
    const m = ln.match(/^(\d+|-)\t(\d+|-)\t(.+)$/);
    if (!m) continue;
    const p = m[3];
    if (/\/metadata\.json$|\/README\.md$|\.gitkeep$/.test(p) || p.startsWith(".bridza/")) continue;
    seeds.push({ path: p, add: m[1] === "-" ? 0 : +m[1], del: m[2] === "-" ? 0 : +m[2] });
  }
  if (!seeds.length) return { ok: true, seeds: [], impacted: [], sourceFiles: 0 };
  // repo source files at the branch tip; contents read from the task worktree
  // (a full checkout of the branch) or, failing that, the main working tree.
  const all = git(root, ["ls-tree", "-r", "--name-only", branch]).trim().split("\n").filter(Boolean);
  const files = all.filter((f) => IMPORT_EXTS.has(path.posix.extname(f)) && !f.startsWith(".bridza/") && !f.includes("node_modules/")).slice(0, 5000);
  const wt = taskWorktree(root, pipeline, task);
  const readRoot = fs.existsSync(path.join(wt, ".git")) ? wt : root;
  const read = (f) => { try { return fs.readFileSync(path.join(readRoot, f), "utf8"); } catch (e) { return ""; } };
  const incoming = buildReverseImportGraph(files, read);
  const dist = reverseClosure(incoming, seeds.map((s) => s.path));
  const impacted = [...dist.entries()].filter(([, d]) => d > 0).map(([p, d]) => ({ path: p, distance: d })).sort((a, b) => a.distance - b.distance || a.path.localeCompare(b.path));
  // #9 — the actual connections, so the UI can draw a node-link graph (not just
  // anonymous rings): importer → the file it imports, both inside the blast set.
  const inBlast = new Set([...seeds.map((s) => s.path), ...impacted.map((i) => i.path)]);
  const edges = [];
  for (const [imported, importers] of incoming) {
    if (!inBlast.has(imported)) continue;
    for (const importer of importers) if (inBlast.has(importer)) edges.push({ from: importer, to: imported });
  }
  return { ok: true, branch, seeds, impacted, edges: edges.slice(0, 600), sourceFiles: files.length };
}

// The task branch timeline: the prompt/result commits, newest first. Each
// commit carries its file changes (--numstat: per-file +/− line counts) plus
// the stage + kind (prompt/result) parsed from the bridza commit subject, so
// the UI can render a change timeline with churn — not just subjects.
export function taskTimeline(root, pipeline, task) {
  const branch = taskBranchName(pipeline, task);
  if (!isGitRepo(root) || !branchExists(root, branch)) return { ok: false, error: "no task branch yet", commits: [] };
  const base = taskTarget(root, pipeline, task);
  const range = branchExists(root, base) ? base + ".." + branch : branch;
  // \x01 separates commits, \x1f separates header fields; numstat lines follow each header
  const log = git(root, ["log", "--numstat", "--format=%x01%H%x1f%an%x1f%s%x1f%cI", range]);
  const commits = [];
  for (const rec of log.split("\x01")) {
    if (!rec.trim()) continue;
    const lines = rec.split("\n");
    const [sha, author, subject, date] = lines[0].split("\x1f");
    if (!sha) continue;
    const files = [];
    let add = 0, del = 0;
    for (const ln of lines.slice(1)) {
      const m = ln.match(/^(\d+|-)\t(\d+|-)\t(.+)$/);
      if (!m) continue;
      const a = m[1] === "-" ? 0 : +m[1], d = m[2] === "-" ? 0 : +m[2];
      files.push({ path: m[3], add: a, del: d, binary: m[1] === "-" });
      add += a; del += d;
    }
    // new model: one commit per stage, subject "…): done|failed · tool · exit N"
    // (old branches may still carry prompt/result pairs — parse those too)
    const sm = subject.match(/^bridza\(([^/)]+)\/([^/)]+)\/([^)]+)\):\s*(prompt|result|done|failed)/);
    // a chat turn's own commit — not a stage, so it carries `turn` instead of a
    // stage id, and the app resolves a turn's diff through it
    const cm = subject.match(/^bridza\([^)]*\/chat\):\s*turn\s+(\d+)/);
    commits.push({ sha, author, subject, date, stage: sm ? sm[3] : null, kind: sm ? sm[4] : (cm ? "chat" : null), turn: cm ? +cm[1] : null, files, add, del });
  }
  return { ok: true, branch, commits };
}

export function createPR(root, pipeline, task, targetBranch) {
  if (!isGitRepo(root)) return { ok: false, error: "not a git repository" };
  const branch = taskBranchName(pipeline, task);
  if (!branchExists(root, branch)) return { ok: false, error: "task branch does not exist — run a stage first" };

  const ghAvailable = toolAvailable("gh");
  let repoUrl = "";
  try {
    const remote = git(root, ["remote", "get-url", "origin"]).trim();
    const m = remote.match(/github\.com[/:]([^/]+)\/([^/.]+)/);
    if (!m) return { ok: false, error: "no GitHub remote found — add a GitHub origin first" };
    repoUrl = `https://github.com/${m[1]}/${m[2]}`;
  } catch (e) { return { ok: false, error: "no remote origin configured" }; }

  const target = targetBranch || taskTarget(root, pipeline, task);
  // The compose page: where every fallback sends the user, so the button is
  // never a dead click whatever `gh` is or isn't on this machine.
  const composeUrl = `${repoUrl}/compare/${target}...${branch}?expand=1`;
  const dir = taskDirOn(root, pipeline, task);   // numbered on disk ("00000017-slug")
  let title = task, body = "";
  try {
    const meta = JSON.parse(fs.readFileSync(path.join(root, rel.taskMeta(pipeline, dir)), "utf8"));
    if (meta.title) title = meta.title;
  } catch (e) { /* no metadata */ }
  try {
    const ctx = fs.readFileSync(path.join(root, rel.taskContext(pipeline, dir)), "utf8").trim();
    if (ctx) body = ctx.replace(/^\s*#.*\n+/, "").slice(0, 2000);
  } catch (e) { /* no context */ }

  if (ghAvailable) {
    try {
      execFileSync("gh", ["auth", "status"], { encoding: "utf8", cwd: root, stdio: ["ignore", "ignore", "pipe"] });
    } catch (e) {
      return { ok: false, fallback: true, error: "not logged in to GitHub CLI — run `gh auth login`", url: composeUrl, title, body };
    }

    try {
      // `gh pr view <branch>` answers with the branch's LATEST pr whatever its
      // state, so a closed or merged one would block every future PR for the
      // branch. Only an OPEN one is a reason not to create.
      const existing = execFileSync("gh", ["pr", "view", branch, "--json", "url,state"], { encoding: "utf8", cwd: root, stdio: ["ignore", "pipe", "ignore"] });
      const j = JSON.parse(existing);
      if (j.url && j.state === "OPEN") return { ok: true, url: j.url, existing: true };
    } catch (e) { /* no existing PR */ }

    try {
      let hasUpstream = false;
      try {
        hasUpstream = !!git(root, ["rev-parse", "--abbrev-ref", `${branch}@{upstream}`]).trim();
      } catch (e) { /* no upstream */ }

      if (!hasUpstream) {
        try {
          execFileSync("git", ["push", "-u", "origin", branch], { encoding: "utf8", cwd: root, stdio: ["ignore", "pipe", "pipe"] });
        } catch (e) {
          const err = String((e && e.stderr) || (e && e.message) || e);
          return { ok: false, error: "push failed: " + firstLine(err) };
        }
      }

      const args = ["pr", "create", "--base", target, "--head", branch];
      if (title) args.push("--title", title);
      if (body) args.push("--body", body);
      const out = execFileSync("gh", args, { encoding: "utf8", cwd: root, stdio: ["ignore", "pipe", "pipe"] });
      const urlMatch = out.match(/https:\/\/github\.com\/[^\/]+\/[^\/]+\/pull\/\d+/);
      return { ok: true, url: urlMatch ? urlMatch[0] : out.trim() };
    } catch (e) {
      const err = String((e && e.stderr) || (e && e.message) || e);
      return { ok: false, fallback: true, error: "gh pr create failed: " + firstLine(err), url: composeUrl, title, body };
    }
  }

  // No `gh` at all: not an error the user can act on here — hand the UI the
  // compose link and say why it took that road.
  return { ok: false, fallback: true, error: "GitHub CLI (gh) not installed — opening the compose page", url: composeUrl, title, body };
}
