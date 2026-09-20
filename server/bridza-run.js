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
import { randomUUID, createHash } from "node:crypto";
import { DATA_DIR, taskBranchName, rel, safeRef, CLI_TOOLS, STARTER_PIPELINES, pipelineFlows, gateSatisfied } from "../core/domain.js";

export { DATA_DIR, taskBranchName };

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
      const t = JSON.parse(git(root, ["show", branch + ":" + rel.taskMeta(pipeline, task)]));
      if (t && typeof t.target === "string" && t.target.trim()) return t.target.trim();
    } catch (e) { /* no metadata on the task branch yet */ }
  }
  try {
    const m = JSON.parse(fs.readFileSync(path.join(root, rel.taskMeta(pipeline, task)), "utf8"));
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
export function pendingConflict(root, target) {
  if (currentBranch(root) === target) {
    const files = conflictedFiles(root);
    if (files.length) return { dir: path.resolve(root), files, target };
  }
  const mwt = path.join(worktreeBase(root), "_finalize");
  try {
    if (fs.existsSync(path.join(mwt, ".git"))) {
      const files = conflictedFiles(mwt);
      if (files.length || git(mwt, ["status", "--porcelain"]).trim()) return { dir: path.resolve(mwt), files, target: currentBranch(mwt) || target };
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
  const ctx = rel.taskContext(pipeline, task), metaRel = rel.taskMeta(pipeline, task);
  try {
    if (!fs.existsSync(path.join(wt, ctx)) && fs.existsSync(path.join(root, ctx))) {
      fs.mkdirSync(path.dirname(path.join(wt, ctx)), { recursive: true });
      fs.copyFileSync(path.join(root, ctx), path.join(wt, ctx));
    }
    const src = readJ(path.join(root, metaRel));
    const cur = readJ(path.join(wt, metaRel));
    const next = cur ? healTaskFlow(cur, src) : src;
    if (next && next !== cur) writeTaskMeta(wt, pipeline, task, next);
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
    const rp = rel.task(pipeline, task) + "/README.md";
    fs.writeFileSync(path.join(wt.worktree, rp), renderTaskReadme(meta));
    git(wt.worktree, ["add", "--", rp]);
    if (git(wt.worktree, ["diff", "--cached", "--name-only"]).trim())
      git(wt.worktree, ["-c", "user.name=bridza", "-c", "user.email=bridza@local", "commit", "-m", `bridza: refresh ${safeRef(pipeline)}/${safeRef(task)} README`]);
  } catch (e) { /* best-effort */ }
  // open the worktree AND surface the README dashboard in a tab, so the data is
  // visible even if the editor's file tree hasn't refreshed.
  const readmeAbs = path.join(wt.worktree, rel.task(pipeline, task), "README.md");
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
  const f = path.join(wtOrRoot, rel.taskMeta(pipeline, task));
  if (!fs.existsSync(f)) return { v: 1, pipeline: safeRef(pipeline), task: safeRef(task), tracking: {} };
  try {
    const j = JSON.parse(fs.readFileSync(f, "utf8"));
    if (!j.tracking || typeof j.tracking !== "object") j.tracking = {};
    return j;
  } catch (e) { return { v: 1, pipeline: safeRef(pipeline), task: safeRef(task), tracking: {} }; }
}
function writeTaskMeta(wtOrRoot, pipeline, task, meta) {
  const f = path.join(wtOrRoot, rel.taskMeta(pipeline, task));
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

// ── live run registry ───────────────────────────────────────────────────────
// The in-process truth of what is running RIGHT NOW. Committed metadata can say
// "running" forever after a crashed run; this registry can't — entries exist
// only while runStage is actually executing in this server process. Each entry
// keeps a kill handle so the user can stop a run from the app.
const ACTIVE_RUNS = new Map();
export function listActiveRuns() {
  return [...ACTIVE_RUNS.values()].map(({ kill, ...r }) => r);
}

// Stop the live run(s) of a task (optionally one stage). SIGTERM the tool's
// process; runStage's close handler then records the run as "stopped" and
// commits the result, so the timeline shows the stop — not a phantom crash.
export function stopRuns(pipeline, task, stage) {
  const p = safeRef(pipeline), t = safeRef(task), s = stage ? safeRef(stage) : null;
  let stopped = 0;
  for (const r of ACTIVE_RUNS.values()) {
    if (r.pipeline !== p || r.task !== t || (s && r.stage !== s)) continue;
    if (typeof r.kill === "function") { try { r.kill(); stopped++; } catch (e) { /* already gone */ } }
  }
  return { ok: stopped > 0, stopped, error: stopped ? undefined : "no live run for that task" };
}

// ── focused context: linked tickets injected into the stage prompt ──────────
// plan.json carries links: { "<pipeline>/<task>": ["<pipeline>/<task>", …] } —
// the tickets the user attached to a task as context. Each linked ticket's
// title + context.md is folded into the prompt so it shapes the work directly.
function readTaskField(root, pipeline, task, relPath) {
  const branch = taskBranchName(pipeline, task);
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
      const m = JSON.parse(readTaskField(root, lp, lt, rel.taskMeta(lp, lt)) || "{}");
      if (m.title) title = m.title;
      if (!ref && m.ref) ref = "#" + m.ref + " ";
    } catch (e) { /* no metadata — use the id */ }
    const ctx = (readTaskField(root, lp, lt, rel.taskContext(lp, lt)) || "").trim();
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
  try { meta = JSON.parse(readTaskField(root, p, t, rel.taskMeta(p, t))); }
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
    const rawEmit = emit;
    emit = (ev) => {
      if (ev.t === "out" && typeof ev.d === "string") outTail = (outTail + ev.d).slice(-4000);
      else if (ev.t === "cmd" && typeof ev.cmd === "string") outTail = (outTail + "$ " + ev.cmd + "\n").slice(-4000);
      rawEmit(ev);
    };
    const end = (obj) => { if (ended) return; ended = true; if (runKey) ACTIVE_RUNS.delete(runKey); emit({ t: "end", ...obj }); resolve(obj); };
    const { pipeline, task, stage, prompt, system, shell = [], workingDir = ".", stageContext, stageName, taskTitle, wallSeconds } = body || {};
    const picked = resolveRunnableTool(body && body.tool);
    if (picked.error) return end({ exit: 1, errorKind: picked.error.startsWith("unknown") ? "unknown-tool" : "no-tool", error: picked.error });
    const tool = picked.tool;
    const toolId = picked.toolId;
    if (picked.fellBackFrom) emit({ t: "out", d: "· " + picked.fellBackFrom + " not installed — falling back to " + toolId + "\n" });
    const model = (body && body.model) || process.env["BRIDZA_" + String(toolId).toUpperCase() + "_MODEL"] || "";
    const bad = validRef(pipeline, "pipeline") || validRef(task, "task") || validRef(stage, "stage");
    if (bad) return end({ exit: 1, errorKind: "bad-ref", error: bad });
    // plan gate: a task wired behind others (a flow handoff, or hand-drawn
    // deps) can't run any stage until its upstream tasks are done
    const blocked = blockedByPlan(root, pipeline, task);
    if (blocked) return end({ exit: 1, status: "blocked", errorKind: "plan-gate", error: blocked });
    runKey = safeRef(pipeline) + "/" + safeRef(task) + "/" + safeRef(stage) + "#" + Date.now();
    const runEntry = { pipeline: safeRef(pipeline), task: safeRef(task), stage: safeRef(stage), tool: toolId, startedAt: nowISO(), kill: null };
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
    let sessionId = null; // LLM session id: opencode/codex capture it, claude picks it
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
      fs.mkdirSync(path.join(W, rel.stageOutputs(pipeline, task, sid)), { recursive: true });
      const gk = path.join(W, rel.stageOutputs(pipeline, task, sid), ".gitkeep");
      if (!fs.existsSync(gk)) fs.writeFileSync(gk, "");
      if (typeof stageContext === "string") fs.writeFileSync(path.join(W, rel.stageContext(pipeline, task, sid)), stageContext);

      const meta = readTaskMeta(W, pipeline, task);
      // self-heal the task metadata so the README/app always have identity
      if (taskTitle && !meta.title) meta.title = taskTitle;
      if (!meta.branch) meta.branch = wt.branch;
      if (!Array.isArray(meta.stages)) meta.stages = [];
      if (!meta.stages.includes(sid)) meta.stages.push(sid);
      if (!meta.status) meta.status = "in-progress";
      const track = meta.tracking[sid] || (meta.tracking[sid] = { status: "idle", seconds: 0, runs: [] });
      track.status = "running";
      track.runs.push({ tool: toolId, model: model || null, prompt: prompt || "", startedAt, status: "running" });
      writeTaskMeta(W, pipeline, task, meta);
      // EVERY "Run stage" press appends the typed prompt to a human-readable
      // file next to the stage — .bridza/pipelines/<p>/<t>/<stage>/prompts.md —
      // carried by the stage's single commit, readable/greppable/diffable.
      const plog = path.join(W, rel.stage(pipeline, task, sid), "prompts.md");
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
        return end({ exit, status, errorKind, error, branch: wt.branch, resultCommit: null, files: [], sessionId });
      }
      try {
        // stage first so the changed-files list (minus scaffolding) can be
        // recorded INTO the metadata that this same commit will carry.
        git(W, ["add", "-A"]);
        const metaRel = rel.taskMeta(pipeline, task);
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
        Object.assign(r, { finishedAt: nowISO(), exit, status, files, sessionId, error: error || null, log: outTail.trim() || null });
        writeTaskMeta(W, pipeline, task, meta);
        try { fs.writeFileSync(path.join(W, rel.task(pipeline, task), "README.md"), renderTaskReadme(meta)); } catch (e) { /* readme is best-effort */ }
        const rLines = [
          `bridza(${safeRef(pipeline)}/${safeRef(task)}/${sid}): ${status} · ${toolId} · exit ${exit}`
            + (files.length ? ` · ${files.length} file${files.length === 1 ? "" : "s"}` : ""),
          "", `Stage: ${stageName || sid}`, `Tool: ${toolId}${model ? " · " + model : ""}`,
        ];
        if (taskTitle) rLines.splice(3, 0, `Task: ${taskTitle}`);
        if (sessionId) rLines.push(`opencode-session: ${sessionId}`);
        if (prompt && prompt.trim()) rLines.push("", "Prompt:", prompt.trim().slice(0, 2000));
        rLines.push("", files.length ? `Files (${files.length}): ${files.slice(0, 12).join(", ")}${files.length > 12 ? ", …" : ""}` : "No file changes");
        if (error) rLines.push("", "Error: " + error);
        const c = commitWorktree(W, rLines.join("\n"));
        // record the stage's commit on the run record (needs a second metadata
        // write + amend so the sha lives inside the commit it names — skip the
        // amend dance; the UI resolves diffs from the timeline instead)
        if (c.committed) emit({ t: "commit", phase: "result", sha: c.sha });
        // remember this task's session so the next stage can resume it
        if (reuse && sessionId) setTaskSession(root, pipeline, task, toolId, { id: sessionId, model: sessionModel });
        end({ exit, status, errorKind, error, branch: wt.branch, resultCommit: c.sha || null, files, sessionId });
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
    let toolError = null;
    const onJsonEvent = (ev) => {
      if (!ev || typeof ev !== "object") return;
      if (ev.sessionID && !sessionId) { sessionId = ev.sessionID; emit({ t: "session", tool: toolId, sessionId }); }
      const p = ev.part || {};
      if (ev.type === "text" && typeof p.text === "string") emit({ t: "out", d: p.text + "\n" });
      else if (ev.type === "tool") emit({ t: "out", d: "· " + (p.tool || p.name || "tool") + (p.state && p.state.status ? " (" + p.state.status + ")" : "") + "\n" });
      else if (ev.type === "step_finish" && p.tokens) emit({ t: "out", d: "· step · " + p.tokens.total + " tokens\n" });
      else if (ev.type === "error") {
        const e = ev.error || {};
        toolError = (e.data && e.data.message) || e.message || e.name || "tool reported an error";
        emit({ t: "out", d: "✖ " + toolError + "\n" });
      }
    };
    let jbuf = "";
    const onStdout = (d) => {
      if (tool.stream !== "json") {
        const text = d.toString();
        // stdout-id tools (codex): sniff the minted session id from its output
        if (tool.sessionRe && !sessionId) { const m = text.match(tool.sessionRe); if (m) { sessionId = m[1]; emit({ t: "session", tool: toolId, sessionId }); } }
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
    // focused context (linked tickets) rides along in the prompt — the linked
    // tasks' intent plays a bigger role in shaping this stage's work.
    const focus = focusedContext(root, pipeline, task);
    // An empty stage prompt must NOT error the tool: a stage with no typed input
    // still runs off its system prompt + upstream outputs. Default the text sent
    // to the tool (the stored run record keeps showing "no prompt — defaults").
    const basePrompt = (prompt && prompt.trim()) ? prompt : DEFAULT_STAGE_PROMPT;
    const fullPrompt = focus ? String(basePrompt) + "\n\n" + focus : basePrompt;
    // session reuse (opt-in per task): one session per (tool, model) across the
    // task's stages. claude picks the id up front (start→resume); opencode/codex
    // mint it and we capture it below. A model change starts a fresh session.
    let session = null;
    reuse = !!tool.sessionIdSource && !!readTaskMeta(W, pipeline, task).reuseSession;
    if (reuse) {
      const prev = getTaskSession(root, pipeline, task, toolId);
      if (prev && prev.id && (prev.model || "") === sessionModel) {
        session = { id: prev.id, mode: "resume" };
        if (tool.sessionIdSource === "client") sessionId = prev.id;
      } else if (tool.sessionIdSource === "client") {
        sessionId = randomUUID();
        session = { id: sessionId, mode: "start" };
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
      if (toolError) return resultCommit(1, "failed", "tool-error", toolError);
      runShell(0);
    });
  });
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

// How long the agent gets to resolve a conflicted merge. Much longer than
// aiCommitMessage's 90s: this one reads both sides, reasons about them and
// writes the files back. `BRIDZA_AI_MERGE=0` turns the whole attempt off.
const AI_MERGE_TIMEOUT = Number(process.env.BRIDZA_AI_MERGE_TIMEOUT || 300000);

// Markers survive `git add` — staging a file that still says `<<<<<<<` clears
// its unmerged (U) status without resolving anything, so the index alone can
// LIE about a resolution. Content is the truth. Only the bracket markers are
// checked, never `=======`: that one is a legitimate line in prose/markdown.
export function hasConflictMarkers(dir, files) {
  return (files || []).some((f) => {
    try { return /^(<{7}|>{7})([ \t].*)?$/m.test(fs.readFileSync(path.join(dir, f), "utf8")); }
    catch (e) { return false; }   // unreadable/deleted — a deletion is a legitimate resolution
  });
}

// Content fingerprint of one file in the paused merge; null when it isn't there
// (a deletion, which IS a resolution). Used to prove the agent actually touched
// every conflicted file — the only check that catches a BINARY conflict, where
// git leaves "ours" on disk and there are no markers to look for.
const fileStamp = (dir, f) => {
  try { return createHash("sha1").update(fs.readFileSync(path.join(dir, f))).digest("hex"); }
  catch (e) { return null; }
};

// #49 — a conflicted merge handed to an agent, STREAMED. git has stopped
// mid-merge with the markers on disk, which is exactly the input a coding CLI is
// good at — so the conflict dialog offers "Fix with AI" alongside the three
// human options, and this runs it. cwd = the paused merge (the checkout
// in-place, or the `_finalize` worktree), so the agent also picks up the repo's
// own merge guidelines (CLAUDE.md / AGENTS.md / CONTRIBUTING.md).
//
// Returns { kill, done } like termRun: every line the agent prints is emitted as
// a {t:"out"} event WHILE it works — the user watches the merge happen instead
// of staring at a spinner — and `kill` stops it (the HTTP layer wires that to a
// client disconnect). `done` resolves { ok: true, tool, files } only when
// NOTHING is left unresolved; `ok: false` is never an error, it means "hand it
// back to the human", which is what the dialog's other three buttons are for.
export function aiResolveConflict(mwt, files, { timeout = AI_MERGE_TIMEOUT, tool: wanted = "opencode", emit = () => { } } = {}) {
  const settled = (v) => ({ kill() { }, done: Promise.resolve(v) });
  if (!files || !files.length) return settled({ ok: false, reason: "no-conflict" });
  if (process.env.BRIDZA_AI_MERGE === "0") return settled({ ok: false, reason: "disabled" });
  const r = resolveRunnableTool(wanted);
  if (r.error) return settled({ ok: false, reason: "no-agent", error: r.error });
  const tool = r.tool, id = r.toolId;
  const prompt = [
    "A git merge in this working tree stopped with conflicts. Resolve it.",
    "",
    "Conflicted files:",
    ...files.map((f) => "  - " + f),
    "",
    "Do this:",
    "1. Read each file and work out what the merged content SHOULD be. Where the two sides are additive, keep BOTH; pick a side only where they genuinely contradict.",
    "2. Follow this repository's own conventions and merge guidelines (CLAUDE.md, AGENTS.md, CONTRIBUTING.md) wherever they say anything relevant.",
    "3. Remove every conflict marker (<<<<<<<, =======, >>>>>>>). None may remain.",
    "4. `git add` each file you resolved.",
    "",
    "Do NOT commit. Do NOT run `git merge --continue`, `git merge --abort`, `rebase`, `reset`, `checkout` or `push`. Do NOT touch files outside the list above. Bridza commits the finished merge itself.",
    "If you cannot work out the correct resolution for a file, leave its markers exactly as they are — a human takes it from there. Never guess.",
  ].join("\n");
  // the fingerprint every verdict is judged against — taken BEFORE the agent runs
  const before = files.map((f) => fileStamp(mwt, f));
  const args = tool.args({ prompt, system: "", model: "" });
  emit({ t: "cmd", cmd: [tool.bin, ...args.map((a) => { const s = String(a); const sh = s.length > 160 ? s.slice(0, 157) + "…" : s; return /\s|"/.test(sh) ? JSON.stringify(sh) : sh; })].join(" ") });
  // detached = own process GROUP, so a stop reaps the agent AND its children
  const child = spawn(tool.bin, args, { cwd: mwt, env: { ...process.env, PWD: mwt }, stdio: ["ignore", "pipe", "pipe"], detached: true });
  let stopped = false, timedOut = false;
  const kill = () => { stopped = true; killTree(child); };
  const done = new Promise((resolve) => {
    let ended = false;
    const timer = setTimeout(() => { timedOut = true; killTree(child); }, timeout);
    const end = (v) => { if (ended) return; ended = true; clearTimeout(timer); resolve(v); };
    // opencode streams one JSON event per line (tool.stream === "json") — show
    // the prose + tool activity, not raw JSON (same event shapes runStage reads).
    let jbuf = "";
    const onOut = (d) => {
      if (tool.stream !== "json") return emit({ t: "out", d: d.toString() });
      jbuf += d.toString();
      let nl;
      while ((nl = jbuf.indexOf("\n")) >= 0) {
        const line = jbuf.slice(0, nl); jbuf = jbuf.slice(nl + 1);
        if (!line.trim()) continue;
        let ev = null;
        try { ev = JSON.parse(line); } catch (e) { emit({ t: "out", d: line + "\n" }); continue; }
        const p = (ev && ev.part) || {};
        if (ev.type === "text" && typeof p.text === "string") emit({ t: "out", d: p.text + "\n" });
        else if (ev.type === "tool") emit({ t: "out", d: "· " + (p.tool || p.name || "tool") + (p.state && p.state.status ? " (" + p.state.status + ")" : "") + "\n" });
        else if (ev.type === "error") emit({ t: "out", d: "✖ " + (((ev.error || {}).data || {}).message || (ev.error || {}).message || "the agent reported an error") + "\n" });
      }
    };
    child.stdout.on("data", onOut);
    child.stderr.on("data", (d) => emit({ t: "out", d: d.toString() }));
    child.on("error", (e) => end({ ok: false, reason: "agent-failed", tool: id, error: firstLine(e) }));
    child.on("close", (code) => {
      if (timedOut) return end({ ok: false, reason: "agent-failed", tool: id, error: `the agent hit the ${Math.round(timeout / 1000)}s limit` });
      if (stopped) return end({ ok: false, reason: "stopped", tool: id });
      if (code) return end({ ok: false, reason: "agent-failed", tool: id, error: "the agent exited with code " + code });
      end(aiVerdict(mwt, files, before, id, emit));
    });
  });
  return { kill, done };
}

// Did the agent actually resolve it? Judged on CONTENT first, and NOTHING is
// staged until that passes: staging a file clears its unmerged (U) entry, and
// that entry is what VS Code's 3-way merge editor runs on — a half-done attempt
// must leave the conflict exactly as git left it for the human who gets it next.
//
//   file CHANGED (sha1 before/after) — the only check that catches a BINARY
//     conflict, where git leaves "ours" on disk and there are no markers to find
//   no marker survives            — the index LIES (`git add` on a marker-laden
//     file clears its U entry), so content is the truth
//   index agrees once staged      — belt and braces
function aiVerdict(mwt, files, before, id, emit) {
  const untouched = files.filter((f, i) => fileStamp(mwt, f) === before[i]);
  if (untouched.length) { emit({ t: "out", d: `\n✖ left untouched: ${untouched.join(", ")}\n` }); return { ok: false, reason: "unresolved", tool: id, left: untouched }; }
  if (hasConflictMarkers(mwt, files)) { emit({ t: "out", d: "\n✖ conflict markers are still in the files — nothing was staged\n" }); return { ok: false, reason: "unresolved", tool: id }; }
  // markers gone → make the index agree with the disk (the agent may have edited
  // without staging; `-A` also covers a file it resolved by deleting)
  for (const f of files) { try { git(mwt, ["add", "-A", "--", f]); } catch (e) { /* gone or outside the tree */ } }
  const left = conflictedFiles(mwt);
  if (left.length) { emit({ t: "out", d: `\n✖ still unmerged: ${left.join(", ")}\n` }); return { ok: false, reason: "unresolved", tool: id, left }; }
  emit({ t: "out", d: `\n✓ ${files.length} file${files.length === 1 ? "" : "s"} resolved — no markers left, index clean\n` });
  return { ok: true, tool: id, files };
}

// The dialog's "Fix with AI" button, end to end: find the paused merge, let an
// agent try it (streaming every line back), and — only on a FULL resolution —
// land it through finishConflict(), the exact path the "Finish merge" button
// drives, with its existing guard (it refuses while anything is still unmerged)
// and its existing `_finalize` teardown. No second way to commit a merge exists.
//
// A paused REBASE is refused up front: it sits on a detached HEAD, where
// finishConflict would commit the resolution off the target branch entirely.
// The human keeps VS Code / Finish / Abort on every outcome short of ok:true.
export function resolveConflictWithAi(root, { dir, pipeline, task, target, message, tool } = {}, emit = () => { }) {
  const finish = (v) => { emit({ t: "end", ...v }); return v; };
  const settled = (v) => ({ kill() { }, done: Promise.resolve(finish(v)) });
  const mwt = dir && fs.existsSync(String(dir)) ? path.resolve(String(dir)) : null;
  if (!mwt) return settled({ ok: false, reason: "no-conflict", error: "no conflict directory given" });
  const files = conflictedFiles(mwt);
  if (!files.length) return settled({ ok: false, reason: "no-conflict", error: "nothing is conflicting in that folder" });
  if (!currentBranch(mwt)) return settled({ ok: false, reason: "detached", files });
  emit({ t: "cwd", dir: mwt });
  emit({ t: "out", d: `· ${files.length} conflicted file${files.length === 1 ? "" : "s"}: ${files.join(", ")}\n` });
  const h = aiResolveConflict(mwt, files, { tool, emit: (ev) => { if (ev.t !== "end") emit(ev); } });
  const done = h.done.then((v) => {
    if (!v.ok) return finish({ ...v, files });
    const fin = finishConflict(root, { dir: mwt, pipeline, task, target, message });
    if (!fin.ok) return finish({ ok: false, reason: "finish-failed", tool: v.tool, error: fin.error, files });
    emit({ t: "out", d: `✓ merge committed → ${fin.target} ${String(fin.head).slice(0, 7)}\n` });
    return finish({ ok: true, tool: v.tool, files, target: fin.target, head: fin.head });
  });
  return { kill: h.kill, done };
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
  // a merge paused into a different target is only ever finished or aborted
  // explicitly — never landed as a side effect of finalizing somewhere else
  if (pending && (pending.files.length || pending.target !== target))
    return { ok: false, conflict: true, target: pending.target, style, files: pending.files, dir: pending.dir, detached: !currentBranch(pending.dir), autocommit };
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
  let mwt = root, cleanup = null, msg = "";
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
    try { const m = JSON.parse(git(root, ["show", branch + ":" + rel.taskMeta(pipeline, task)])); if (m.title && m.title !== safeRef(task)) title = m.title; } catch (e) { /* no metadata */ }
    try { refNum = (JSON.parse(fs.readFileSync(path.join(root, DATA_DIR, "refs.json"), "utf8")).refs || {})[key] || null; } catch (e) { /* no refs yet */ }
    msg = [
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
      //
      // #49 — the agent is OFFERED, not imposed: the conflict goes to the
      // dialog with a fourth button ("Fix with AI") next to VS Code / Finish /
      // Abort, and pressing it streams the agent's work over
      // POST /conflict/ai-resolve (resolveConflictWithAi). Running it from here
      // would block finalize for minutes with nothing to show, and would decide
      // for the user what they may want to do by hand.
      //
      // `message` rides along so an AI/Finish resolution commits under the
      // descriptive merge subject built above, not the generic fallback.
      // `detached` = a paused REBASE: its detached HEAD can't be finished onto
      // the target branch, so the dialog offers the agent nowhere near it.
      return { ok: false, conflict: true, target, style, files, dir: mwt, message: msg, detached: !currentBranch(mwt), autocommit, mainResolved };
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
// A git WORKTREE has a `.git` FILE pointing back at the parent repo; a real
// checkout has a `.git` DIRECTORY. Only the former is ever disposable. Tearing a
// finished/abandoned merge down used to `rm -rf` ANY directory `git worktree
// remove` refused — so one path that resolved differently from the repo root (a
// symlinked root, /var vs /private/var on macOS) would delete the user's whole
// repository. Nothing is deleted now unless it really is a throwaway worktree.
const isDisposableWorktree = (dir) => { try { return fs.statSync(path.join(dir, ".git")).isFile(); } catch (e) { return false; } };

export function finishConflict(root, { dir, pipeline, task, target, message } = {}) {
  const mwt = dir && fs.existsSync(dir) ? path.resolve(dir) : null;
  if (!mwt) return { ok: false, error: "no conflict directory given" };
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
    if (mwt !== path.resolve(root)) {
      try { git(root, ["worktree", "remove", "--force", mwt]); }
      catch (e) { if (isDisposableWorktree(mwt)) fs.rmSync(mwt, { recursive: true, force: true }); }   // else: leave it alone, the merge is committed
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
export function abortConflict(root, { dir } = {}) {
  if (!dir) return { ok: false, error: "no directory given" };
  const mwt = path.resolve(String(dir));
  if (mwt !== path.resolve(root)) {
    try { git(root, ["worktree", "remove", "--force", mwt]); }
    catch (e) {
      if (!isDisposableWorktree(mwt)) return { ok: false, error: "that folder is a repository checkout, not a disposable merge worktree — abort the merge where it lives" };
      fs.rmSync(mwt, { recursive: true, force: true });
    }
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
    commits.push({ sha, author, subject, date, stage: sm ? sm[3] : null, kind: sm ? sm[4] : null, files, add, del });
  }
  return { ok: true, branch, commits };
}
