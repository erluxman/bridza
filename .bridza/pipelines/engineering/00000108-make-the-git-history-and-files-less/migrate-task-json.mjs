#!/usr/bin/env node
// Migrate every Bridza task to the lean model: one task.json per task holding
// the brief, config and a replayable timeline (initial → events[patch] → final).
// Reads: task metadata.json/context.md (branch tip preferred), stage prompts,
// every commit that touched the task (all branches), pipeline stage outputs.
// Writes: <task dir>/task.json in THIS worktree. Nothing is committed.
//
//   node migrate-task-json.mjs [--root <repo>] [--only <pipeline/task>] [--dry]

import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const ROOT = path.resolve(opt("--root", process.cwd()));
const ONLY = opt("--only", null);
const DRY = args.includes("--dry");
const DATA = ".bridza";
const INLINE_MAX = 64 * 1024;

const git = (a, ok = true) => {
  try { return execFileSync("git", a, { cwd: ROOT, encoding: "utf8", maxBuffer: 64 << 20, stdio: ["ignore", "pipe", "ignore"] }); }
  catch (e) { if (ok) return ""; throw e; }
};
const iso = (s) => new Date(s).toISOString().replace(/\.\d{3}Z$/, "Z");
const fmt = (s) => { s = Math.round(s || 0); const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60; return h ? `${h}h ${m}m` : m ? `${m}m ${x}s` : `${x}s`; };
const readJSON = (p) => { try { return JSON.parse(fs.readFileSync(p, "utf8")); } catch { return null; } };
const sha256 = async (s) => { const { createHash } = await import("node:crypto"); return createHash("sha256").update(s).digest("hex"); };

// ── RFC 6902 diff + apply (objects recurse, arrays replace whole) ─────────────
function diff(a, b, p = "") {
  const ops = [];
  const isObj = (v) => v && typeof v === "object" && !Array.isArray(v);
  if (isObj(a) && isObj(b)) {
    for (const k of Object.keys(a)) if (!(k in b)) ops.push({ op: "remove", path: p + "/" + esc(k) });
    for (const k of Object.keys(b)) {
      if (!(k in a)) ops.push({ op: "add", path: p + "/" + esc(k), value: b[k] });
      else ops.push(...diff(a[k], b[k], p + "/" + esc(k)));
    }
    return ops;
  }
  if (JSON.stringify(a) !== JSON.stringify(b)) ops.push({ op: "replace", path: p || "/", value: b });
  return ops;
}
const esc = (k) => k.replace(/~/g, "~0").replace(/\//g, "~1");
function apply(doc, ops) {
  doc = structuredClone(doc);
  for (const o of ops) {
    const parts = o.path.split("/").slice(1).map((s) => s.replace(/~1/g, "/").replace(/~0/g, "~"));
    let cur = doc;
    for (const k of parts.slice(0, -1)) { if (!(k in cur)) cur[k] = {}; cur = cur[k]; }
    const k = parts[parts.length - 1];
    if (o.op === "remove") delete cur[k]; else cur[k] = structuredClone(o.value);
  }
  return doc;
}

// ── pipelines: flow → stage → expected output names ──────────────────────────
const pipelinesDir = path.join(ROOT, DATA, "pipelines");
const pipelineDefs = {};
for (const p of fs.readdirSync(pipelinesDir)) {
  const def = readJSON(path.join(pipelinesDir, p, ".metadata", "metadata.json"));
  if (def) pipelineDefs[p] = def;
}
function expectedOutputs(pipeline, flow, stage) {
  const def = pipelineDefs[pipeline]; if (!def) return [];
  const flows = def.flows || [{ id: "", stages: def.stages || [] }];
  const f = flows.find((x) => x.id === flow) || flows[0];
  const s = (f?.stages || []).find((x) => x.id === stage);
  return (s?.outputs || []).map((o) => o.name);
}

const refs = readJSON(path.join(ROOT, DATA, "refs.json")) || {};
const TASK_RE = /^bridza(?:\(([^/)]+)\/([^/)]+)(?:\/([^)]+))?\))?:?\s*(.*)$/;

// ── one task ─────────────────────────────────────────────────────────────────
async function migrate(pipeline, dir) {
  const rel = `${DATA}/pipelines/${pipeline}/${dir}`;
  const meta0 = readJSON(path.join(ROOT, rel, "metadata.json"));
  if (!meta0) return null;
  const id = meta0.id || dir.replace(/^\d{8}-/, "");
  const key = `${pipeline}/${id}`;
  if (ONLY && ONLY !== key) return null;
  const branch = `bridza/${key}`;
  const hasBranch = !!git(["rev-parse", "--verify", "-q", branch]).trim();
  const warn = [];

  // task dir may be spelled numbered or bare on different branches
  const spellings = new Set([rel, `${DATA}/pipelines/${pipeline}/${id}`]);
  if (hasBranch) {
    const tree = git(["ls-tree", "-r", "--name-only", branch, `${DATA}/pipelines/${pipeline}/`]);
    for (const line of tree.split("\n")) {
      const m = line.match(new RegExp(`^(${DATA}/pipelines/${pipeline}/(?:\\d{8}-)?${id})/metadata\\.json$`));
      if (m) spellings.add(m[1]);
    }
  }
  const showAt = (ref, p) => { for (const s of spellings) { const out = git(["show", `${ref}:${s}/${p}`]); if (out) return out; } return ""; };
  const tipRef = hasBranch ? branch : "HEAD";
  const meta = (hasBranch && JSON.parse(showAt(branch, "metadata.json") || "null")) || meta0;
  const context = showAt(tipRef, "context.md") || (fs.existsSync(path.join(ROOT, rel, "context.md")) ? fs.readFileSync(path.join(ROOT, rel, "context.md"), "utf8") : "");
  const stages = (meta.stages || []).map((s) => (typeof s === "string" ? s : s.id));
  const target = meta.target || "main";

  // ── commits touching the task, across all refs ──
  const seen = new Map();
  const collect = (a, all = true) => {
    for (const rec of git(["log", ...(all ? ["--all"] : []), "--date-order", "--format=%H%x1f%an%x1f%aI%x1f%s", ...a]).split("\n")) {
      const [sha, author, date, subject] = rec.split("\x1f"); if (sha && !seen.has(sha)) seen.set(sha, { sha, author, date, subject });
    }
  };
  for (const s of spellings) collect(["--", s]);
  collect(["--fixed-strings", `--grep=${key}`]);
  if (hasBranch) collect([`${target}..${branch}`], false);
  const commits = [...seen.values()].sort((a, b) => new Date(a.date) - new Date(b.date));
  const numstat = (sha) => git(["show", "--numstat", "--format=", "--diff-filter=ADM", sha]).split("\n").filter(Boolean).map((l) => {
    const [a, d, p] = l.split("\t"); return { path: p, additions: a === "-" ? null : +a, deletions: d === "-" ? null : +d };
  }).filter((f) => !f.path.startsWith(DATA + "/") || (/\/outputs\/[^/]+$/.test(f.path) && !f.path.endsWith(".gitkeep")));
  const isOutputPath = (p) => /\/outputs\/[^/]+$/.test(p) || (/\.md$/.test(p) && !p.includes("/"));
  const statusOf = (sha) => Object.fromEntries(git(["show", "--name-status", "--format=", sha]).split("\n").filter(Boolean).map((l) => { const [s, p] = l.split("\t"); return [p, s[0]]; }));

  // ── document state ──
  const stageState = Object.fromEntries(stages.map((s) => [s, "idle"]));
  const stageSecs = Object.fromEntries(stages.map((s) => [s, 0]));
  const glyph = { idle: "⏳", running: "🔄", done: "✅", failed: "❌", abandoned: "❌" };
  const stagesLine = () => `${stages.filter((s) => stageState[s] === "done").length}/${stages.length}` + stages.map((s) => ` · ${s} ${glyph[stageState[s]] || "⏳"}`).join("");
  const doneLines = [];
  const lead = () => (meta.title || id).replace(/…$/, "").trim();
  const summary = (state) => `${lead()}\n\nDone so far\n${doneLines.length ? doneLines.map((l) => "- " + l).join("\n") : "- nothing yet"}\n\nStatus: ${stagesLine().split(" ·")[0]} stages · ${state}\n\nBridza-Task: #${meta.ref ?? refs.refs?.[key] ?? "?"}`;
  const createdAt = commits.find((c) => /inbox promote|add task/.test(c.subject))?.date || commits[0]?.date || new Date().toISOString();
  let doc = {
    title: meta.title || id, ref: meta.ref ?? refs.refs?.[key] ?? null, intent: context.trim(),
    summary: summary("in-progress"),
    status: { state: "in-progress", stages: stagesLine(), time: "0s", branch, target, finalized: false, archived: false },
    config: { v: 2, id, pipeline, type: meta.type || "", flow: meta.flow || "", outputMode: meta.outputMode || "docs",
      stages: stages.map((s) => ({ id: s, intent: (showAt(tipRef, `${s}/context.md`) || "").trim() })), routing: {} },
  };
  const initial = structuredClone(doc);
  const events = [];
  const push = (at, actor, action, extra, mutate) => {
    const before = structuredClone(doc);
    if (mutate) mutate(doc);
    const patch = diff(before, doc);
    if (!patch.length && /^(field\.edited|flow\.changed|tags\.changed)$/.test(action)) return;
    events.push({ id: events.length + 1, at: iso(at), actor, action, ...extra, patch });
  };
  const H = (user) => ({ kind: "human", user });
  const AG = (tool, model) => ({ kind: "agent", tool, model: model || null });
  const SYS = { kind: "system" };

  // ── pending run.started from tracking, to interleave with commits ──
  const runsByStage = {};
  for (const [sid, tr] of Object.entries(meta.tracking || {})) runsByStage[sid] = [...(tr.runs || [])];
  const pending = []; // {at, fn}
  for (const [sid, runs] of Object.entries(runsByStage)) runs.forEach((r, i) => {
    if (r.startedAt) pending.push({ at: r.startedAt, fn: () => push(r.startedAt, H("user"), "run.started",
      { stage: sid, tool: r.tool, model: r.model || null, prompt: r.prompt || "", sessionId: r.sessionId || undefined },
      (d) => { stageState[sid] = "running"; d.status.stages = stagesLine(); }) });
    if (r.status === "failed" && r.finishedAt) pending.push({ at: r.finishedAt, fn: () => push(r.finishedAt, AG(r.tool, r.model), "run.failed",
      { stage: sid, exit: r.exit ?? null, seconds: r.seconds ?? null, error: r.error || null, reply: tail(r.log) },
      (d) => { stageState[sid] = "failed"; d.status.stages = stagesLine(); }) });
    if (r.status === "running" && (runs[i + 1] || meta.finalized || tr(sid).status === "done")) {
      const at = runs[i + 1]?.startedAt || r.startedAt;
      pending.push({ at, fn: () => push(at, SYS, "run.abandoned", { stage: sid, startedAt: r.startedAt, note: "Run never reported a result; a later run or finalize superseded it." },
        (d) => { stageState[sid] = "abandoned"; d.status.stages = stagesLine(); }) });
    }
  });
  function tr(sid) { return meta.tracking?.[sid] || {}; }
  function tail(log) { if (!log) return null; const l = String(log).trim().split("\n").filter((x) => !/^· (step|done)/.test(x)); return l.slice(-3).join("\n").slice(0, 600) || null; }
  const flushPending = (upTo) => { pending.sort((a, b) => new Date(a.at) - new Date(b.at)); while (pending.length && new Date(pending[0].at) <= new Date(upTo)) pending.shift().fn(); };

  // ── walk commits ──
  const outputsSeen = new Set();
  for (const c of commits) {
    flushPending(c.date);
    const m = c.subject.match(TASK_RE);
    const body = m ? m[4] : c.subject;
    const isBridza = /^bridza/.test(c.subject);
    const user = c.author === "bridza" ? "user" : c.author;
    let mm;
    if (/refresh .* README$/.test(c.subject) || /^bridza: edit plan/.test(c.subject) || /inbox (capture|discard)/.test(c.subject)) continue;
    const stAll = statusOf(c.sha);
    const namesMe = c.subject.includes(key) || c.subject.includes(`/${id} `) || c.subject.endsWith(`/${id}`);
    const touchesCtx = [...spellings].find((sp) => stAll[sp + "/context.md"]);
    const addsMeta = [...spellings].some((sp) => stAll[sp + "/metadata.json"] === "A");
    if (/inbox promote|^bridza: add task/.test(c.subject)) { if (!events.some((e) => e.action === "task.created")) push(c.date, H(user), "task.created", { commit: c.sha.slice(0, 7) }); continue; }
    if ((mm = body.match(/^(\S+) runs on (\S+)$/)) || (mm = c.subject.match(/· (\S+) runs on (\S+)$/))) {
      const [, sid, tool] = mm; push(c.date, H(user), "stage.picked", { stage: sid, commit: c.sha.slice(0, 7) }, (d) => { d.config.routing[sid] = { tool, model: "" }; }); continue;
    }
    const mine = m && m[2] && (m[2] === id || m[2].replace(/^\d{8}-/, "") === id);
    if (m && m[3] && mine && /^done ·/.test(body)) {
      const sid = m[3]; const [, tool] = body.match(/done · (\S+)/) || []; const exit = +(body.match(/exit (\d+)/)?.[1] ?? 0);
      const run = (runsByStage[sid] || []).find((r) => r.status === "done" && !r._used); if (run) run._used = true;
      const st = statusOf(c.sha); const files = numstat(c.sha).map((f) => ({ path: f.path, status: st[f.path] || "M", ...f, path: f.path }));
      const want = new Set(expectedOutputs(pipeline, meta.flow, sid));
      const outputs = [];
      for (const f of files) {
        const base = path.basename(f.path);
        const isOut = want.has(base) || want.has(f.path) || isOutputPath(f.path);
        if (!isOut) continue;
        const content = git(["show", `${c.sha}:${f.path}`]);
        const o = { name: base, path: f.path, kind: "text", bytes: Buffer.byteLength(content), sha256: await sha256(content) };
        if (o.bytes <= INLINE_MAX) o.content = content; else o.ref = `.bridza/.cache/outputs/${meta.ref ?? refs.refs?.[key]}/${events.length + 1}/${base}`;
        outputs.push(o); outputsSeen.add(f.path);
      }
      const codeFiles = files.filter((f) => !outputs.some((o) => o.path === f.path));
      const secs = run?.seconds ?? (run?.startedAt && run?.finishedAt ? Math.round((new Date(run.finishedAt) - new Date(run.startedAt)) / 1000) : null);
      doneLines.push(`${sid}: ${outputs.length ? outputs.map((o) => o.name).join(", ") : codeFiles.length + " files"} (${tool}${secs != null ? ", " + fmt(secs) : ""})`);
      push(run?.finishedAt || c.date, AG(tool, run?.model), "run.finished",
        { stage: sid, exit, seconds: secs, sessionId: run?.sessionId || undefined, commit: c.sha.slice(0, 7), reply: tail(run?.log),
          ...(run?.log ? { log: { ref: `.bridza/.cache/logs/${meta.ref ?? refs.refs?.[key]}/${events.length + 1}.log`, bytes: Buffer.byteLength(run.log) } } : {}),
          ...(codeFiles.length ? { files: codeFiles.map(({ path: p, status, additions, deletions }) => ({ path: p, status, additions, deletions })), codePatch: { commit: c.sha, note: "historical per-run commit; full diff = git show <commit>" } } : {}),
          ...(outputs.length ? { outputs } : {}) },
        (d) => { stageState[sid] = exit === 0 ? "done" : "failed"; stageSecs[sid] = Math.max(stageSecs[sid], secs || 0); d.status.stages = stagesLine(); d.status.time = fmt(Object.values(stageSecs).reduce((a, b) => a + b, 0)); d.summary = summary("in-progress"); });
      continue;
    }
    if (m && m[3] && mine && /^prompt ·/.test(body)) continue; // older prompt-commit; run.started comes from tracking
    if ((mm = body.match(/^edit task context of \S+/))) { const ctx = showAt(c.sha, "context.md"); push(c.date, H(user), "field.edited", { field: "intent", commit: c.sha.slice(0, 7) }, (d) => { if (ctx) d.intent = ctx.trim(); }); continue; }
    if ((mm = c.subject.match(/assign task #refs? .*#(\d+) → (\S+)/)) && mm[2] === key) { push(c.date, SYS, "field.edited", { field: "ref", commit: c.sha.slice(0, 7) }, (d) => { d.ref = +mm[1]; }); continue; }
    if ((mm = body.match(/^retarget \S+ → (?:flow "([^"]+)"|(\S+))/)) && namesMe) { push(c.date, H(user), "flow.changed", { to: mm[1] || mm[2], commit: c.sha.slice(0, 7), note: /progress discarded/.test(body) ? "progress discarded" : undefined }, (d) => { const nm = JSON.parse(showAt(c.sha, "metadata.json") || "null"); if (nm?.flow) d.config.flow = nm.flow; }); continue; }
    if (/^archive task/.test(body) && namesMe) { push(c.date, H(user), "task.archived", { commit: c.sha.slice(0, 7) }, (d) => { d.status.archived = true; }); continue; }
    if (/^set tags on task/.test(body)) { push(c.date, H(user), "tags.changed", { commit: c.sha.slice(0, 7), tags: refs.taskTags?.[key] || [] }); continue; }
    if (/^merge main into|^merge \S+ into/.test(body)) { push(c.date, SYS, "target.synced", { commit: c.sha.slice(0, 7) }); continue; }
    if ((/^finalize /.test(body) && namesMe) || new RegExp(`^Merge branch '${branch}'`).test(c.subject)) {
      push(c.date, H(user), "task.finalized", { commit: c.sha.slice(0, 7), into: target }, (d) => { d.status.state = "done"; d.status.finalized = true; d.summary = summary("done"); }); continue;
    }
    if (/^delete task|^retire #/.test(body) && namesMe) { push(c.date, H(user), "task.deleted", { commit: c.sha.slice(0, 7) }); continue; }
    if (addsMeta && !events.some((e) => e.action === "task.created")) { push(c.date, H(user), "task.created", { commit: c.sha.slice(0, 7), message: c.subject }); continue; }
    // any other commit on the task branch (human work, e.g. "address review findings")
    const st = statusOf(c.sha); const files = numstat(c.sha).map((f) => ({ path: f.path, status: st[f.path] || "M", additions: f.additions, deletions: f.deletions }));
    const outputs = [];
    for (const f of files) if (outputsSeen.has(f.path) || isOutputPath(f.path)) {
      const content = git(["show", `${c.sha}:${f.path}`]); const o = { name: path.basename(f.path), path: f.path, kind: "text", bytes: Buffer.byteLength(content), sha256: await sha256(content) };
      if (o.bytes <= INLINE_MAX) o.content = content; outputs.push(o);
    }
    const codeFiles = files.filter((f) => !outputs.some((o) => o.path === f.path));
    if (!files.length && !outputs.length && !touchesCtx) continue; // content-free touch (e.g. a parent's finalize merging this dir)
    doneLines.push(`${body || c.subject} (${c.author === "bridza" ? "bridza" : user}${codeFiles.length ? ", " + codeFiles.length + " files" : ""})`);
    const sid = m && m[3] && mine && stages.includes(m[3]) ? m[3] : undefined;
    push(c.date, c.author === "bridza" ? SYS : H(user), c.author === "bridza" ? "git.commit" : "human.commit",
      { ...(sid ? { stage: sid } : {}), message: c.subject, commit: c.sha.slice(0, 7), ...(codeFiles.length ? { files: codeFiles, codePatch: { commit: c.sha } } : {}), ...(outputs.length ? { outputs } : {}) },
      (d) => { if (sid && c.author !== "bridza") { stageState[sid] = "done"; d.status.stages = stagesLine(); } if (touchesCtx) { const ctx = git(["show", `${c.sha}:${touchesCtx}/context.md`]); if (ctx.trim()) d.intent = ctx.trim(); } d.summary = summary(d.status.state); });
  }
  for (const [sid, runs] of Object.entries(runsByStage)) for (const r of runs) if (r.status === "done" && !r._used && r.finishedAt)
    pending.push({ at: r.finishedAt, fn: () => { doneLines.push(`${sid}: no files changed (${r.tool}${r.seconds != null ? ", " + fmt(r.seconds) : ""})`);
      push(r.finishedAt, AG(r.tool, r.model), "run.finished", { stage: sid, exit: r.exit ?? 0, seconds: r.seconds ?? null, sessionId: r.sessionId || undefined, reply: tail(r.log), note: "no commit: run changed no files" },
        (d) => { stageState[sid] = "done"; stageSecs[sid] = Math.max(stageSecs[sid], r.seconds || 0); d.status.stages = stagesLine(); d.status.time = fmt(Object.values(stageSecs).reduce((a, b) => a + b, 0)); d.summary = summary(d.status.state); }); } });
  flushPending("2999-01-01");
  if (refs.archived?.[key] && !doc.status.archived) push(new Date().toISOString(), SYS, "task.archived", { note: "from refs.json; commit not found" }, (d) => { d.status.archived = true; });

  // replay check
  let replay = initial; for (const e of events) replay = apply(replay, e.patch);
  if (JSON.stringify(replay) !== JSON.stringify(doc)) warn.push("REPLAY MISMATCH");
  if (!events.length) warn.push("no events");
  if (!hasBranch) warn.push("no branch (main-only stub)");

  const task = { title: doc.title, ref: doc.ref, intent: doc.intent, summary: doc.summary, status: doc.status, config: doc.config, timeline: { initial, events, final: doc } };
  const out = path.join(ROOT, rel, "task.json");
  if (!DRY) fs.writeFileSync(out, JSON.stringify(task, null, 2) + "\n");
  return { key, ref: doc.ref, events: events.length, bytes: Buffer.byteLength(JSON.stringify(task)), warn, out: path.relative(ROOT, out) };
}

// ── main ─────────────────────────────────────────────────────────────────────
const report = [];
for (const p of Object.keys(pipelineDefs)) {
  for (const dir of fs.readdirSync(path.join(pipelinesDir, p))) {
    if (dir.startsWith(".")) continue;
    const r = await migrate(p, dir).catch((e) => ({ key: `${p}/${dir}`, events: 0, bytes: 0, warn: ["ERROR " + (e.stack || e.message)] }));
    if (r) report.push(r);
  }
}
report.sort((a, b) => (a.ref ?? 1e9) - (b.ref ?? 1e9));
for (const r of report) console.log(`#${String(r.ref ?? "?").padStart(3)}  ${String(r.events).padStart(3)} ev  ${String(Math.round(r.bytes / 1024)).padStart(4)} KB  ${r.key}${r.warn.length ? "   ⚠ " + r.warn.join("; ") : ""}`);
console.log(`\n${report.length} tasks · ${report.reduce((a, r) => a + r.events, 0)} events · ${Math.round(report.reduce((a, r) => a + r.bytes, 0) / 1024)} KB total · ${report.filter((r) => r.warn.length).length} with warnings${DRY ? " · DRY RUN, nothing written" : ""}`);
