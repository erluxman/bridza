// task-record.js — the lean task record (task.json, v2). Pure: no fs, no git.
//
// One file per task. Reads top-down like a brief (title, intent, summary,
// status), then config, then the timeline: `initial` (whole document at
// creation) → `events[]` (each with an RFC 6902 patch of ONLY what changed) →
// `final` (whole document now). `initial` + every patch must replay to `final`.
// Spec: .bridza/pipelines/engineering/00000108-make-the-git-history-and-files-less/lean-task-history.md

export const TASK_FILE = "task.json";
export const KEY_ORDER = ["title", "ref", "intent", "summary", "status", "config", "timeline"];
const GLYPH = { idle: "⏳", running: "🔄", done: "✅", failed: "❌", abandoned: "❌" };

// ── RFC 6902 (add / replace / remove; objects recurse, arrays replace whole) ──
const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const esc = (k) => k.replace(/~/g, "~0").replace(/\//g, "~1");
const unesc = (k) => k.replace(/~1/g, "/").replace(/~0/g, "~");

export function diff(a, b, p = "") {
  const ops = [];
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

export function apply(doc, ops) {
  doc = structuredClone(doc);
  for (const o of ops) {
    if (o.path === "/" || o.path === "") { doc = structuredClone(o.value); continue; }
    const parts = o.path.split("/").slice(1).map(unesc);
    let cur = doc;
    for (const k of parts.slice(0, -1)) { if (!isObj(cur[k]) && !Array.isArray(cur[k])) cur[k] = {}; cur = cur[k]; }
    const k = parts[parts.length - 1];
    if (o.op === "remove") delete cur[k]; else cur[k] = structuredClone(o.value);
  }
  return doc;
}

// ── the document ─────────────────────────────────────────────────────────────
export function fmtSecs(s) {
  s = Math.round(s || 0);
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60;
  return h ? `${h}h ${m}m` : m ? `${m}m ${x}s` : `${x}s`;
}

// Per-stage state derived from the events so far (the doc never stores it twice).
export function stageStates(events, stages) {
  const st = Object.fromEntries(stages.map((s) => [s, "idle"]));
  for (const e of events) {
    if (!e.stage || !(e.stage in st)) continue;
    if (e.action === "run.started") st[e.stage] = "running";
    else if (e.action === "run.finished") st[e.stage] = (e.exit ?? 0) === 0 ? "done" : "failed";
    else if (e.action === "run.failed") st[e.stage] = "failed";
    else if (e.action === "run.abandoned") st[e.stage] = "abandoned";
    else if (e.action === "stage.approved" || e.action === "review.addressed") st[e.stage] = "done";
  }
  return st;
}

export function stagesLine(events, stages) {
  const st = stageStates(events, stages);
  const done = stages.filter((s) => st[s] === "done").length;
  return `${done}/${stages.length}` + stages.map((s) => ` · ${s} ${GLYPH[st[s]] || "⏳"}`).join("");
}

export function totalSeconds(events) {
  const per = {};
  for (const e of events) if (e.stage && e.seconds != null && /^run\.(finished|failed)$/.test(e.action)) per[e.stage] = (per[e.stage] || 0) + e.seconds;
  return Object.values(per).reduce((a, b) => a + b, 0);
}

// The running summary = the commit body. Deterministic; the lead paragraph is
// whatever the record carries in `lead` (a stage-completing agent may rewrite
// it later — never on timer ticks or field edits).
export function renderSummary(doc, events, lead) {
  const stages = doc.config.stages.map((s) => s.id);
  const done = [];
  for (const e of events) {
    if (e.action === "run.finished" && e.stage) {
      const what = e.outputs?.length ? e.outputs.map((o) => o.name).join(", ") : fileList(e.files);
      done.push(`${e.stage}: ${what} (${e.actor?.tool || "agent"}${e.seconds != null ? ", " + fmtSecs(e.seconds) : ""})`);
    } else if (e.action === "review.addressed") done.push(`review fixes applied (${e.actor?.user || "human"}, ${fileList(e.files)})`);
    else if (e.action === "human.commit") done.push(`${e.message || "manual change"} (${e.actor?.user || "human"}, ${fileList(e.files)})`);
  }
  const status = `${stagesLine(events, stages).split(" ·")[0]} stages · ${doc.status.state}`;
  return `${lead || doc.title}\n\n${summaryBody(done, status, doc.ref)}`;
}
const fileList = (files) => !files?.length ? "no files changed" : files.length <= 3 ? files.map((f) => String(f.path || f).split("/").pop()).join(", ") : files.length + " files";
const summaryBody = (done, status, ref) => `Done so far\n${done.length ? done.map((l) => "- " + l).join("\n") : "- nothing yet"}\n\nStatus: ${status}\n\nBridza-Task: #${ref ?? "?"}`;

// First real paragraph of a context.md (skips the "# title" heading), one line, capped.
export function firstParagraph(text, max = 240) {
  const paras = String(text || "").split(/\n\s*\n/).map((x) => x.trim()).filter((x) => x && !x.startsWith("#"));
  const p = (paras[0] || "").replace(/\s+/g, " ");
  return p.length > max ? p.slice(0, max - 1).replace(/\s+\S*$/, "") + "…" : p;
}

// The task branch's ONE commit message, from today's v1 metadata (+ context.md):
// subject = title, body = lead paragraph + running summary. Until the runner
// writes task.json itself, this is how the amended commit stays in step.
export function commitMessageFromV1(meta, context = "", fallbackTitle = "") {
  const rec = fromV1(meta, context);
  const events = rec.timeline.events.filter((e) => e.action !== "migrated.from-v1");
  const subject = String(meta.title || fallbackTitle || meta.id || "task").split("\n")[0].slice(0, 72);
  const lead = firstParagraph(context);
  const body = renderSummary(rec.timeline.final, events, lead || subject).split("\n\n").slice(1).join("\n\n");
  return subject + "\n\n" + (lead && lead !== subject ? lead + "\n\n" : "") + body;
}

// Recompute the derived fields (status line, time, summary) from events.
function refresh(doc, events, lead) {
  const stages = doc.config.stages.map((s) => s.id);
  doc.status.stages = stagesLine(events, stages);
  doc.status.time = fmtSecs(totalSeconds(events));
  doc.summary = renderSummary(doc, events, lead);
  return doc;
}

// Enforce the on-disk key order so the brief reads first; unknown keys survive after.
export function orderKeys(rec) {
  const out = {};
  for (const k of KEY_ORDER) if (k in rec) out[k] = rec[k];
  for (const k of Object.keys(rec)) if (!(k in out)) out[k] = rec[k];
  return out;
}

export function newRecord({ title, ref = null, intent = "", id, pipeline, type = "", flow = "", outputMode = "docs", stages = [], routing = {}, branch, target = "main" }) {
  const doc = {
    title, ref, intent, summary: "",
    status: { state: "in-progress", stages: "", time: "0s", branch, target, finalized: false, archived: false },
    config: { v: 2, id, pipeline, type, flow, outputMode, stages: stages.map((s) => (typeof s === "string" ? { id: s, intent: "" } : s)), routing },
  };
  refresh(doc, [], null);
  return orderKeys({ ...doc, timeline: { initial: structuredClone(doc), events: [], final: structuredClone(doc) } });
}

// Append one event. `mutate(doc)` edits a clone of `final`; the patch is the
// diff — only what changed. Derived fields are refreshed after the mutation.
export function appendEvent(rec, { at = new Date().toISOString(), actor, action, ...extra }, mutate) {
  const before = rec.timeline.final;
  const events = rec.timeline.events;
  const next = structuredClone(before);
  if (mutate) mutate(next);
  const draft = { id: events.length + 1, at, actor, action, ...extra };
  refresh(next, [...events, draft], rec.lead ?? null);
  const patch = diff(before, next);
  const event = { ...draft, patch };
  const out = { ...rec, timeline: { initial: rec.timeline.initial, events: [...events, event], final: next } };
  for (const k of KEY_ORDER) if (k !== "timeline" && k in next) out[k] = next[k];
  return orderKeys(out);
}

export function replay(rec) {
  let d = rec.timeline.initial;
  for (const e of rec.timeline.events) d = apply(d, e.patch);
  return d;
}
export function verifyReplay(rec) {
  return JSON.stringify(replay(rec)) === JSON.stringify(rec.timeline.final);
}
// Text of the file: key order enforced, refuses a record that does not replay.
export function serialize(rec) {
  if (!verifyReplay(rec)) throw new Error("task.json does not replay: initial + patches ≠ final");
  return JSON.stringify(orderKeys(rec), null, 2) + "\n";
}

// ── v1 bridge (dual-read until the code migration lands) ─────────────────────
// Project a v2 record onto the v1 metadata shape the app reads today
// (stages[], routing, tracking[stage] = { status, seconds, runs[] }).
export function toV1Meta(rec) {
  const d = rec.timeline?.final || rec;
  const stages = d.config.stages.map((s) => s.id);
  const tracking = {};
  const open = {};
  for (const e of rec.timeline?.events || []) {
    if (!e.stage || !stages.includes(e.stage)) continue;
    const t = tracking[e.stage] || (tracking[e.stage] = { status: "idle", seconds: 0, runs: [] });
    if (e.action === "run.started") { open[e.stage] = { tool: e.tool || e.actor?.tool || null, model: e.model || null, prompt: e.prompt || "", startedAt: e.at, status: "running", sessionId: e.sessionId }; t.runs.push(open[e.stage]); t.status = "running"; }
    else if (/^run\.(finished|failed|abandoned)$/.test(e.action)) {
      const r = open[e.stage] || (t.runs[t.runs.length] = { tool: e.actor?.tool || null, model: e.actor?.model || null, prompt: "", startedAt: e.at });
      delete open[e.stage];
      r.status = e.action === "run.finished" ? ((e.exit ?? 0) === 0 ? "done" : "failed") : "failed";
      r.finishedAt = e.at; r.exit = e.exit ?? null; r.files = (e.files || []).map((f) => f.path).concat((e.outputs || []).map((o) => o.path || o.name));
      if (e.commit) r.commit = e.commit;
      if (e.reply) r.log = e.reply;
      t.status = r.status; t.seconds += e.seconds || 0;
    } else if (e.action === "stage.approved" || e.action === "review.addressed") t.status = "done";
  }
  return {
    v: 1, id: d.config.id, pipeline: d.config.pipeline, title: d.title, ref: d.ref, type: d.config.type, flow: d.config.flow, template: "",
    outputMode: d.config.outputMode, branch: d.status.branch, target: d.status.target, stages, routing: d.config.routing || {},
    status: d.status.state === "done" ? "done" : "in-progress", finalized: !!d.status.finalized, archived: !!d.status.archived, tracking, _v2: true,
  };
}

// Lift a v1 metadata.json (+ context.md) into a v2 record: the runs become
// events; anything not reconstructable is one honest `migrated.from-v1` event.
export function fromV1(meta, context = "") {
  const stages = (meta.stages || []).map((s) => (typeof s === "string" ? s : s.id));
  let rec = newRecord({ title: meta.title || meta.id, ref: meta.ref ?? null, intent: String(context || "").trim(), id: meta.id, pipeline: meta.pipeline, type: meta.type, flow: meta.flow, outputMode: meta.outputMode, stages, routing: meta.routing || {}, branch: meta.branch, target: meta.target || "main" });
  const runs = [];
  for (const [sid, tr] of Object.entries(meta.tracking || {})) for (const r of tr.runs || []) runs.push({ sid, r, secs: r.seconds ?? (r.startedAt && r.finishedAt ? Math.round((new Date(r.finishedAt) - new Date(r.startedAt)) / 1000) : tr.seconds ?? null) });
  runs.sort((a, b) => new Date(a.r.startedAt || 0) - new Date(b.r.startedAt || 0));
  for (const { sid, r, secs } of runs) {
    if (r.startedAt) rec = appendEvent(rec, { at: r.startedAt, actor: { kind: "human" }, action: "run.started", stage: sid, tool: r.tool, model: r.model || null, prompt: r.prompt || "", sessionId: r.sessionId });
    if (r.finishedAt) rec = appendEvent(rec, { at: r.finishedAt, actor: { kind: "agent", tool: r.tool, model: r.model || null }, action: r.status === "failed" ? "run.failed" : "run.finished", stage: sid, exit: r.exit ?? null, seconds: secs, sessionId: r.sessionId, ...(r.files?.length ? { files: r.files.map((p) => ({ path: p, status: "M" })) } : {}) });
  }
  const now = new Date().toISOString();
  rec = appendEvent(rec, { at: now, actor: { kind: "system" }, action: "migrated.from-v1", note: "lifted from metadata.json; per-action detail before this point lives in git history" }, (d) => {
    if (meta.finalized) { d.status.state = "done"; d.status.finalized = true; }
    if (meta.archived) d.status.archived = true;
  });
  return rec;
}
