import { agentName } from "../actor.js";
import type { Client } from "@libsql/client";
import type { Handoff } from "../handoff/handoff.js";
import { basename } from "node:path";
import { ACTIVE_MS, liveAgents, recentNotes, rootsOf, taskLine, type PlanNote } from "../plan/live.js";
import { spanOf, type Session } from "../logs/types.js";
import { roleOf, type Run, type RunSession } from "../workflow/runs.js";
import { tasks } from "../store/board.js";
import type { QueryRow } from "../store/queries.js";
import { noteRole, plain, roleName, verbs } from "./words.js";
import { activity, timeline } from "./timeline.js";
export { plain, roleName } from "./words.js";

export function askSentence(q: Pick<QueryRow,"query"|"surface"|"results"|"branch">, role?: string, tool?: string) {
  const subject = agentName(roleName(role), tool).replace(/^./, c => c.toUpperCase());
  const verb = Object.hasOwn(verbs, q.surface) ? verbs[q.surface] : "asked muninn for help";
  if (q.surface === "where_left_off" && q.branch)
    return `${subject} read where the last session on ${plain(q.branch)} left off.`;
  const search = ["search_history","recall","ask","get_related","related","list_lessons"].includes(q.surface);
  const words = search && q.query ? ` for “${plain(q.query)}”` : "";
  return `${subject} ${verb}${words}${search ? ` and found ${q.results} match${q.results === 1 ? "" : "es"}` : ""}.`;
}

export async function questions(db: Client, repo: string | null, roles: Map<string,string>, start: string, end?: string) {
  const { rows } = await db.execute({
    sql: `SELECT session,tool,ts,surface,query,results,branch FROM agent_queries WHERE tool!='terminal'
          AND ts>=? AND ts<=? AND (? IS NULL OR repo=? OR (repo IS NULL AND session IN (SELECT value FROM json_each(?))))
          ${end ? "AND session IN (SELECT value FROM json_each(?))" : ""}
          ORDER BY ts ${end ? "ASC" : "DESC"}`,
    args: [start, end || new Date().toISOString(), repo, repo, JSON.stringify([...roles.keys()]), ...(end ? [JSON.stringify([...roles.keys()])] : [])],
  });
  return rows
    .map(r => ({ at: r.ts, text: askSentence(r as unknown as QueryRow, roles.get(String(r.session)), String(r.tool)) }));
}

type Agent = ReturnType<typeof card>;
function card(repo: string, n?: PlanNote, s?: Session, saved?: RunSession, run?: Run) {
  const span = s && spanOf(s);
  const name = n?.who ? noteRole(n.who) : (s && roleOf(s)) || saved?.role;
  const parentRole = run?.handoffs?.find(h => h.kind === "started" && h.to_role === saved?.role)?.from_role;
  const edits = new Set(s?.events.flatMap(e => e.k === "file" && !e.failed && /edit|write|patch/i.test(e.tool) ? [e.path] : []));
  const task = s?.title || saved?.title || taskLine(s?.task || saved?.task || "");
  const worktree = (s?.cwd && basename(s.cwd)) || saved?.worktree || n?.worktree;
  return {
    repo, question: -1, name: roleName(name), who: n?.who, session: s?.id || saved?.id || n?.session,
    parent: s?.parent || s?.launchedBy || saved?.parent_session || saved?.launched_by || run?.sessions.find(x => x.role === parentRole)?.id,
    sub: !!(s?.parent || saved?.parent_session), run: run?.id,
    branch: plain(s?.branch || saved?.branch || n?.branch || ""), noteBranch: n?.branch,
    worktree: worktree && plain(worktree),
    tool: s?.tool || saved?.tool || n?.tool, task: task && plain(task), edits: edits.size,
    state: (n?.state || "working") as PlanNote["state"] | "quiet", doing: n && plain(n.text), at: n?.at || span?.end || saved?.ended_at,
    start: saved?.started_at || span?.start || n?.at,
    end: span?.end || saved?.ended_at || n?.at,
    options: n?.options?.map(plain) || [], sent: n?.sent, delivered: n?.delivered,
  };
}

export async function presence(db: Client, repo: string, runs: Run[]) {
  const notes = await recentNotes(db, repo);
  const { live, recent } = liveAgents(repo, await rootsOf(db, repo));
  const sessions = new Map(live.map(l => [l.session.id, l.session]));
  for (const s of sessions.values()) {
    const parent = s.launchedBy || s.parent;
    if (parent && recent.has(parent)) sessions.set(parent, recent.get(parent)!);
  }
  const agents: Agent[] = [];
  const add = (n?: PlanNote, s?: Session) => {
    const id = s?.id || n?.session;
    const match = (x: RunSession) => id ? x.id === id && (!n || n.at >= x.started_at)
      : !!n && noteRole(x.role) === noteRole(n.who) && x.branch === n.branch &&
        n.at >= x.started_at && n.at <= x.ended_at;
    const run = runs.find(r => r.sessions.some(match));
    const saved = run?.sessions.find(match);
    agents.push(card(repo, n, s, saved, run));
    if (s) sessions.delete(s.id);
  };
  for (const n of notes) {
    const s = n.session ? sessions.get(n.session) : [...sessions.values()].find(x =>
      roleOf(x).toLowerCase() === n.who.toLowerCase() && (!x.branch || x.branch === n.branch));
    add(n, s || (n.session ? recent.get(n.session) : undefined));
  }
  for (const s of sessions.values()) add(undefined, s);
  // A working note with no live log behind it, and nothing new for a while, is old news: say so instead of "Working".
  const liveIds = new Set(live.map(l => l.session.id));
  for (const a of agents)
    if (a.state === "working" && !(a.session && liveIds.has(a.session)) && a.at && Date.now() - Date.parse(a.at) > ACTIVE_MS) a.state = "quiet";
  // Keep a quiet parent in the tree while a child is still running.
  for (const a of agents) {
    if (a.state === "done" || !a.parent || agents.some(b => b.session === a.parent)) continue;
    const run = runs.find(r => r.id === a.run);
    const parent = run?.sessions.find(x => x.id === a.parent);
    if (parent) agents.push(card(repo, undefined, recent.get(parent.id), parent, run));
  }
  for (const a of agents)
    if (!a.who && !liveIds.has(a.session || "")) a.state = "quiet";
  return agents;
}

export async function board(db: Client, repo: string | null, until = 0) {
  const ids = repo ? [repo] : (await db.execute("SELECT id FROM repos UNION SELECT repo_id FROM plan_notes")).rows.map(r => String(r.id));
  const now = Date.now(), day = now - 86400000;
  const midnight = new Date(now).setHours(0,0,0,0);
  const to = until > 0 && until < now ? until : now, from = to - 3 * 3600000;
  const since = new Date(Math.min(day,midnight)).toISOString();
  const runs = (await db.execute({
    sql: "SELECT data FROM runs WHERE ended_at>=? AND ended_at<=? AND (? IS NULL OR repo_id=?) ORDER BY ended_at DESC",
    args: [since,new Date(now).toISOString(),repo,repo],
  })).rows.map(r => JSON.parse(String(r.data)) as Run);
  const older = from < Date.parse(since) ? (await db.execute({
    sql: "SELECT data FROM runs WHERE ended_at>=? AND ended_at<? AND started_at<=? AND (? IS NULL OR repo_id=?)",
    args:[new Date(from).toISOString(),since,new Date(to).toISOString(),repo,repo],
  })).rows.map(r => JSON.parse(String(r.data)) as Run) : [];
  const agents: Agent[] = [];
  for (const id of ids) agents.push(...await presence(db, id, runs.filter(r => r.repo_id === id)));
  const roles = new Map(runs.flatMap(r => r.sessions.map(s => [s.id, s.role] as const)));
  for (const a of agents) if (a.session) roles.set(a.session, a.name);
  const waiting = agents.filter(a => a.state === "waiting").sort((a,b) => String(a.at).localeCompare(String(b.at)));
  for (const [index,a] of waiting.entries()) a.question = index;
  const claimed = new Set<Agent>();
  const taskRows = await tasks(db, repo, now);
  const work = taskRows.map(t => {
    const agent = agents.find(a => a.repo === t.repo_id && (a.session ? a.session === t.holder_session : a.who === t.holder && a.noteBranch === t.branch));
    if (agent && t.status === "claimed") { claimed.add(agent); agent.task ||= plain(String(t.title)); }
    return { title: plain(String(t.title)), repo: t.repo_id, branch: plain(t.branch), status: t.status, claimed: t.claimed_at,
      holder: t.holder && agentName(noteRole(String(t.holder)), agent?.tool), worktree: agent?.worktree || (t.worktree && plain(t.worktree)),
      question: agent?.question, waiting: t.status === "claimed" && agent?.state === "waiting" && !agent.sent,
      notes: t.notes.map(n => ({ who: roleName(n.who), text: plain(n.text), at: n.at })) };
  });
  const finished = runs.filter(r => !agents.some(a => a.run === r.id && !["done","quiet"].includes(a.state)));
  const last = finished.filter(r => Date.parse(r.ended_at) >= day).map(r => ({
    id: r.id, repo: r.repo_id, start: r.started_at, end: r.ended_at, branch: plain(r.sessions[0]?.branch || ""),
    roles: [...new Set(r.sessions.map(s => agentName(roleName(s.role), s.tool)))],
  }));
  const hasRuns = !!runs.length || !!(await db.execute({sql:"SELECT 1 FROM runs WHERE ? IS NULL OR repo_id=? LIMIT 1",args:[repo,repo]})).rows.length;
  const events = await activity(db,repo,from,to);
  const done = await doneToday(db,repo,midnight,now,runs,finished,agents,taskRows);
  const unclaimedWork = agents.filter(a => a.state === "working" && !claimed.has(a));
  return { waiting, agents, tasks: work, last, hasRuns, unclaimedWork,
    done, timeline:timeline([...runs,...older],agents,events,from,to,now),
    asks: await questions(db, repo, roles, new Date(Date.now() - 3600000).toISOString()) };
}

const names = (xs:string[]) => xs.length > 4 ? xs.slice(0,3).join(", ") + " and " + (xs.length - 3) + " more" : xs.join(", ");

async function doneToday(db:Client, repo:string|null, midnight:number, now:number, runs:Run[], finished:Run[],
  agents:Agent[], taskRows:Awaited<ReturnType<typeof tasks>>) {
  const range = [new Date(midnight).toISOString(),new Date(now).toISOString(),repo,repo];
  const notes = (await db.execute({
    sql: "SELECT * FROM posted_notes WHERE state='done' AND at BETWEEN ? AND ? AND (? IS NULL OR repo_id=?)",
    args:range,
  })).rows as unknown as PlanNote[];
  // A resumed session may belong to several runs. Use the most recent one already started at the time.
  const owner = (id:string, at:string, session?:string|null) => session ? runs.find(r => r.repo_id === id &&
    r.sessions.some(s => s.id === session && s.started_at <= at)) : undefined;
  type Item = {title:string; who:string; at:string; repo:string; branch:string; run?:string; steps?:{who:string; title:string; at:string}[]};
  const items:Item[] = finished.filter(r => Date.parse(r.ended_at) >= midnight).map(r => ({
    title:plain(r.sessions[0]?.title || "Run finished"), who:names([...new Set(r.sessions.map(s => agentName(roleName(s.role),s.tool)))]),
    at:r.ended_at, repo:r.repo_id, branch:plain(r.sessions[0]?.branch || ""), run:r.id, steps:[],
  }));
  for (const t of taskRows) if (t.status === "done" && t.done_at && Date.parse(t.done_at) <= now)
    items.push({title:plain(t.title),who:agentName(noteRole(t.holder || "")),at:t.done_at,repo:t.repo_id,
      branch:plain(t.branch),run:owner(t.repo_id,t.done_at,t.holder_session)?.id});
  // A step posted by a session in a finished run belongs under that run.
  for (const n of notes) {
    const run = owner(n.repo_id,n.at,n.session)?.id;
    const title = plain(n.text), who = agentName(noteRole(n.who),n.tool);
    const parent = run && items.find(i => i.run === run && i.steps);
    if (parent) { parent.steps!.push({who,title,at:n.at}); continue; }
    if (n.session && taskRows.some(t => t.status === "done" && t.repo_id === n.repo_id &&
      t.holder_session === n.session && (t.title === n.text || t.notes.at(-1)?.text === n.text))) continue;
    items.push({title,who,at:n.at,repo:n.repo_id,branch:plain(n.branch),run});
  }
  // An end-of-session handoff can be the only record of work in tools without live logs.
  const handoffs = (await db.execute({
    sql:"SELECT * FROM handoffs WHERE created_at BETWEEN ? AND ? AND (? IS NULL OR repo_id=?)",args:range,
  })).rows as unknown as Handoff[];
  for (const h of handoffs) {
    const done = h.text.match(/^[ \t]*Done:[ \t]*(\S[^\r\n]*)/im)?.[1];
    if (!done || owner(h.repo_id,h.created_at,h.session) || notes.some(n => n.repo_id === h.repo_id && n.session === h.session) ||
      taskRows.some(t => t.repo_id === h.repo_id && t.holder_session === h.session && t.status === "done") ||
      agents.some(a => a.repo === h.repo_id && a.session === h.session && a.state === "working")) continue;
    items.push({title:plain(done),who:agentName(null,h.tool),at:h.created_at,repo:h.repo_id,branch:plain(h.branch)});
  }
  items.sort((a,b) => b.at.localeCompare(a.at));
  return {count:items.length,items};
}
