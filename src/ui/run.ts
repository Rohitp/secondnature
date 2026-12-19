import { agentName } from "../actor.js";
import type { Client } from "@libsql/client";
import { existsSync, globSync } from "node:fs";
import { basename, join } from "node:path";
import { readAny } from "../logs/discover.js";
import { readAntigravity } from "../logs/antigravity.js";
import type { LogEvent } from "../logs/types.js";
import type { Run, RunSession } from "../workflow/runs.js";
import { roleEffects } from "../workflow/effect.js";
import { activity, timeline as agentTimeline } from "./timeline.js";
import { plain, presence, questions, roleName } from "./board.js";

type Step = { at: string; session: string; text: string; until?: string; times?: number; failed?: number };
type Segment = { start: number; end: number; kind: "wait" | "work" | "back" | "sub" | "tick" };
const time = Date.parse;
const verbs = { started: "Started", handoff: "Handed work to", approved: "Approved work from",
  review_rejected: "Sent work back to", rework: "Made a fix after approval for" };

function runAgent(run: Run, role: string) {
  return agentName(roleName(role), run.sessions.find(x => x.role === role)?.tool);
}

function timeline(s: RunSession, run: Run, events: LogEvent[]) {
  const steps: Step[] = [], segments: Segment[] = [];
  const changes = run.handoffs.filter(h => {
    if (h.from_role !== s.role && !h.to_role.split(", ").includes(s.role)) return false;
    // A role can be held by several agents. Only the closest session owns this step.
    const distance = (x: RunSession) => Math.max(0, time(x.started_at) - time(h.at), time(h.at) - time(x.ended_at));
    return run.sessions.filter(x => x.role === s.role).sort((a,b) => distance(a) - distance(b))[0]?.id === s.id;
  });
  const points = events.filter(e => e.ts && time(e.ts) >= time(s.started_at) && time(e.ts) <= time(s.ended_at))
    .map(e => ({ at: e.ts, event: e }));
  const actions = changes.map(h => ({ at: h.at, handoff: h }));
  const sequence = [...points, ...actions].sort((a,b) => time(a.at) - time(b.at));
  let last = s.started_at, fixing = false, waitingFor = "";
  let command = "";
  const add = (at: string, text: string) => {
    const step: Step = { at, session: s.id, text };
    steps.push(step);
    command = "";
    return step;
  };
  const advance = (at: string) => {
    const start = time(last), end = time(at);
    if (end <= start) return;
    const folded = end - start > 180000 && (!!waitingFor || points.length > 0);
    if (folded) add(last, `Waited ${Math.round((end-start)/60000)} min${waitingFor ? " for " + waitingFor : ""}.`).until = at;
    const kind = folded || waitingFor ? "wait" : fixing ? "back" : s.parent_session ? "sub" : "work";
    const prev = segments.at(-1);
    if (prev?.kind === kind) prev.end = end;
    else segments.push({ start, end, kind });
    last = at;
  };
  for (const point of sequence) {
    const at = point.at;
    advance(at);
    waitingFor = "";
    if ("handoff" in point) {
      const h = point.handoff, from = h.from_role === s.role;
      if (h.kind === "review_rejected") {
        if (from) segments.push({ start: time(at), end: time(at), kind: "tick" });
        else fixing = true;
      }
      if (from && h.kind === "handoff") { waitingFor = runAgent(run, h.to_role); fixing = false; }
      if (from || h.kind === "review_rejected" || h.kind === "approved")
        add(at, (from ? verbs[h.kind] + " " + runAgent(run, h.to_role) : runAgent(run, h.from_role).replace(/^./, c => c.toUpperCase()) +
          (h.kind === "approved" ? " approved the work" : " sent the work back")) + (h.note ? " — " + plain(h.note) : "."));
      continue;
    }
    const e = point.event;
    if (e.k === "cmd") {
      // The first line, cut short: the page says what ran, not the whole script.
      const first = plain(e.cmd).split("\n").find(l => l.trim())?.trim() ?? "";
      const cmd = first.length > 120 ? first.slice(0, 119) + "…" : first;
      const step = command === cmd && command ? steps.at(-1)! : add(at, "");
      command = cmd;
      step.times = (step.times || 0) + 1;
      step.failed = (step.failed || 0) + Number(e.failed);
      step.text = `Ran ${cmd}` + (step.times > 1 ? ` ${step.times} times, ${step.failed} failed.` : e.failed ? " and it failed." : cmd.endsWith("…") ? "" : ".");
    } else if (e.k === "file") {
      const verb = /edit|patch|write/i.test(e.tool) ? "Edited" : /grep|glob|search/i.test(e.tool) ? "Searched" : "Read";
      add(at, verb + " " + plain(e.path) + (e.failed ? " and it failed." : "."));
    } else if (e.k === "interrupt") add(at, "You stopped the response.");
  }
  advance(s.ended_at);
  if (!events.length && s.commands) add(s.started_at, `Ran ${s.commands} command${s.commands === 1 ? "" : "s"}, ${s.failed_commands} failed. The log is unavailable.`);
  return { steps, segments };
}

// Read only the logs named by this run. Keep prompts, replies and command output off the page.
function eventsFor(s: RunSession, files: Map<string,string>) {
  try {
    let file = files.get(s.id);
    if (!file && s.parent_session) {
      const parent = files.get(s.parent_session);
      if (parent) {
        const dir = join(parent.replace(/\.jsonl$/, ""), "subagents");
        const child = globSync("**/*.jsonl", { cwd: dir }).find(f => basename(f, ".jsonl") === s.id);
        if (child) file = join(dir, child);
      }
    }
    if (file) return (s.tool === "antigravity" ? readAntigravity(file) : readAny(file)).events;
  } catch { /* archived or removed while the page was open */ }
  return [];
}

export async function runPage(db: Client, id: string, repo: string | null) {
  const row = (await db.execute({sql:"SELECT data FROM runs WHERE id=? AND (? IS NULL OR repo_id=?)",args:[id, repo, repo]})).rows[0];
  if (!row) return null;
  const r = JSON.parse(String(row.data)) as Run;
  r.handoffs ??= [];
  const roles = new Map(r.sessions.map(s => [s.id, s.role]));
  const ids = JSON.stringify([...roles.keys()]);
  const branch = r.sessions.find(s => !s.parent_session && s.branch)?.branch || r.sessions[0]?.branch;
  const agents = await presence(db, r.repo_id, [r]);
  const current = agents.filter(a => a.run === id && !["done","quiet"].includes(a.state) && (!a.at || time(a.at) >= time(r.started_at)));
  const going = !!current.length && !(await db.execute({
    sql: `SELECT 1 FROM runs r,json_each(r.data,'$.sessions') s WHERE r.repo_id=? AND r.started_at>?
          AND json_extract(s.value,'$.id') IN (SELECT value FROM json_each(?)) LIMIT 1`,
    args: [r.repo_id,r.started_at,JSON.stringify(current.map(a => a.session))],
  })).rows.length;
  const end = going ? new Date().toISOString() : r.ended_at;
  const fileRows = await db.execute({sql:"SELECT session,file,archive FROM session_files WHERE session IN (SELECT value FROM json_each(?))",args:[ids]});
  const files = new Map<string,string>();
  for (const f of fileRows.rows) {
    const path = [f.file, f.archive].find(p => typeof p === "string" && existsSync(p));
    if (path) files.set(String(f.session), String(path));
  }
  const lanes = new Map<string,{role:string;tool:string;sub:boolean;steps:Step[];segments:Segment[]}>();
  for (const s of r.sessions) {
    const role = roleName(s.role);
    const lane = lanes.get(role) || { role, tool:s.tool, sub:!!s.parent_session, steps:[] as Step[], segments:[] as Segment[] };
    const events = eventsFor(s, files);
    const active = going && current.some(a => a.session === s.id);
    const latest = active ? events.filter(e => time(e.ts) <= time(end) && time(e.ts) > time(s.ended_at)).at(-1)?.ts : null;
    const {steps, segments} = timeline(latest ? {...s, ended_at:latest} : s, r, events);
    lane.steps.push(...steps);
    lane.segments.push(...segments);
    lanes.set(role,lane);
  }
  for (const lane of lanes.values()) lane.steps.sort((a,b) => time(a.at)-time(b.at));
  const records = (await db.execute({
    sql: `SELECT kind,text,who,tool,created_at FROM records WHERE repo_id=? AND removed_at IS NULL AND
          ((kind='correction' AND session IN (SELECT value FROM json_each(?))) OR
           (kind='decision' AND branch=? AND created_at BETWEEN ? AND ?)) ORDER BY created_at`,
    args:[r.repo_id,ids,branch ?? null,r.started_at,end],
  })).rows.map(x => ({kind:x.kind,text:plain(String(x.text)),tool:x.tool,who:x.kind === "correction" && x.who === "engineer" ? "You" : roleName(String(x.who)),at:x.created_at}));
  const deliveries = (await db.execute({
    sql: `SELECT d.session,d.tool,d.ts,d.event,d.trigger_id,l.id,l.role,
          coalesce((SELECT json_extract(snapshot,'$.text') FROM lesson_versions v
                    WHERE v.lesson_id=l.id AND v.changed_at<=d.ts AND json_extract(snapshot,'$.text') IS NOT NULL
                    ORDER BY v.changed_at DESC LIMIT 1), l.text) text,
          (SELECT verdict FROM feedback f WHERE f.lesson_id=l.id AND f.session=d.session ORDER BY ts DESC LIMIT 1) verdict
          FROM deliveries d JOIN lessons l ON l.id=d.lesson_id WHERE d.outcome='sent'
          AND d.session IN (SELECT value FROM json_each(?)) AND d.ts BETWEEN ? AND ? ORDER BY d.ts`,
    args:[ids,r.started_at,end],
  })).rows;
  const effects = deliveries.some(d => d.role && !d.verdict) ? await roleEffects(db,r.repo_id) : [];
  const told = deliveries.map(d => {
    const effect = effects.find(x => x.id === d.id && ["working","not_working"].includes(x.verdict));
    const help = d.verdict === "helped" ? "Yes. You said it helped." : d.verdict === "wrong" ? "No. You said it was wrong."
      : effect ? "Across runs, " + plain(effect.summary) : "Can't tell. Nothing needed explaining in this run.";
    return { tool:d.tool, role:roleName(roles.get(String(d.session))), text:plain(String(d.text)), at:d.ts, help,
      start:d.event === "SessionStart" || d.event === "SubagentStart", keyword:d.trigger_id && plain(String(d.trigger_id)) };
  });
  const problems = r.handoffs.filter(h => h.kind === "review_rejected" || h.kind === "rework").map(h => ({
    back:h.kind === "review_rejected", from:runAgent(r, h.from_role), to:runAgent(r, h.to_role), at:h.at,
    reason:plain(h.note || h.evidence || "The agent left no reason."),
  }));
  const from = time(r.started_at), to = time(end);
  const chart = agentTimeline([r],going ? current : [],await activity(db,r.repo_id,from,to),from,to,going ? to : Date.now(),true);
  return { timeline:chart, repo:r.repo_id, branch:branch && plain(branch), start:r.started_at, end, going, tokensIn:r.tokens_in ?? 0, tokensOut:r.tokens_out ?? 0,
    cost:r.cost_usd, unpriced:r.cost_unpriced, agents:r.sessions.length, subs:r.sessions.filter(s => s.parent_session).length,
    lanes:[...lanes.values()], problems, told, records, asks:await questions(db,r.repo_id,roles,r.started_at,end) };
}
