import { agentName } from "../actor.js";
import type { Client } from "@libsql/client";
import { basename } from "node:path";
import { ACTIVE_MS, liveAgents, recentNotes, rootsOf, taskLine, type PlanNote } from "../plan/live.js";
import { spanOf, stripPrivate, type Session } from "../logs/types.js";
import { redact } from "../privacy/redact.js";
import { roleOf, type Run, type RunSession } from "../workflow/runs.js";
import { tasks } from "../store/board.js";
import type { QueryRow } from "../store/queries.js";

const verbs: Record<string, string> = {
  search_history: "searched past sessions", recall: "searched past sessions", ask: "looked up past work",
  list_lessons: "looked up lessons", get_related: "looked up related work", related: "looked up related work",
  open_results: "opened search matches", get_runs: "looked up earlier runs", list_repos: "checked which repos muninn reads",
  get_week: "read the weekly report", get_plan: "read the branch plan", where_left_off: "read where the last session left off",
  plan_note: "posted a progress note", record_decision: "recorded a decision", record: "recorded a note", suggest_lesson: "suggested a lesson",
  review_lesson: "reviewed a lesson", add_lesson: "added a lesson", check_answers: "checked for an answer",
  claim_task: "asked to claim a task", task_note: "posted a task note", finish_task: "reported a task finished", release_task: "asked to release a task",
};
const internal = new RegExp(String.raw`\b(?:local-agent-mode-[\w-]+|mcp__[\w-]+|agent_queries|plan_notes|task_notes|${Object.keys(verbs).filter(k => k.includes("_")).join("|")})\b`, "gi");
export const plain = (s: string) => redact(stripPrivate(s)).replace(internal, "muninn");
export const roleName = (s?: string | null) => !s || s === "main" || plain(s) === "muninn" ? "agent" : plain(s);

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
          AND ts>=? AND (? IS NULL OR repo=? OR (repo IS NULL AND session IN (SELECT value FROM json_each(?))))
          ${end ? "AND ts<=? AND session IN (SELECT value FROM json_each(?))" : ""}
          ORDER BY ts ${end ? "ASC" : "DESC"}`,
    args: [start, repo, repo, JSON.stringify([...roles.keys()]), ...(end ? [end, JSON.stringify([...roles.keys()])] : [])],
  });
  return rows
    .map(r => ({ at: r.ts, text: askSentence(r as unknown as QueryRow, roles.get(String(r.session)), String(r.tool)) }));
}

type Agent = ReturnType<typeof card>;
function card(repo: string, n?: PlanNote, s?: Session, saved?: RunSession, run?: Run) {
  const name = n?.who || (s && roleOf(s)) || saved?.role;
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
    state: (n?.state || "working") as PlanNote["state"] | "quiet", doing: n && plain(n.text), at: n?.at || saved?.ended_at,
    start: saved?.started_at || (s && spanOf(s).start) || n?.at,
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
    const match = (x: RunSession) => id ? x.id === id : x.role === n?.who && x.branch === n?.branch;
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
  return agents;
}

export async function board(db: Client, repo: string | null) {
  const ids = repo ? [repo] : (await db.execute("SELECT id FROM repos UNION SELECT repo_id FROM plan_notes")).rows.map(r => String(r.id));
  const since = new Date(Date.now() - 86400000).toISOString();
  const runs = (await db.execute({ sql: "SELECT data FROM runs WHERE ended_at>=? AND (? IS NULL OR repo_id=?) ORDER BY ended_at DESC", args: [since, repo, repo] }))
    .rows.map(r => JSON.parse(String(r.data)) as Run);
  const agents: Agent[] = [];
  for (const id of ids) agents.push(...await presence(db, id, runs.filter(r => r.repo_id === id)));
  const roles = new Map(runs.flatMap(r => r.sessions.map(s => [s.id, s.role] as const)));
  for (const a of agents) if (a.session) roles.set(a.session, a.name);
  const waiting = agents.filter(a => a.state === "waiting").sort((a,b) => String(a.at).localeCompare(String(b.at)));
  for (const [index,a] of waiting.entries()) a.question = index;
  const work = (await tasks(db, repo)).map(t => {
    const agent = agents.find(a => a.repo === t.repo_id && (a.session ? a.session === t.holder_session : a.who === t.holder && a.noteBranch === t.branch));
    if (agent && t.status === "claimed") agent.task ||= plain(String(t.title));
    return { title: plain(String(t.title)), repo: t.repo_id, branch: plain(t.branch), status: t.status, claimed: t.claimed_at,
      holder: t.holder && agentName(roleName(String(t.holder)), agent?.tool), worktree: agent?.worktree || (t.worktree && plain(t.worktree)),
      question: agent?.question, waiting: t.status === "claimed" && agent?.state === "waiting",
      notes: t.notes.map(n => ({ who: roleName(n.who), text: plain(n.text), at: n.at })) };
  });
  const last = runs.filter(r => !agents.some(a => a.run === r.id && a.state !== "done")).map(r => ({
    id: r.id, repo: r.repo_id, start: r.started_at, end: r.ended_at, branch: plain(r.sessions[0]?.branch || ""),
    roles: [...new Set(r.sessions.map(s => agentName(roleName(s.role), s.tool)))],
  }));
  const hasRuns = !!runs.length || !!(await db.execute({sql:"SELECT 1 FROM runs WHERE ? IS NULL OR repo_id=? LIMIT 1",args:[repo,repo]})).rows.length;
  return { waiting, agents, tasks: work, last, hasRuns,
    asks: await questions(db, repo, roles, new Date(Date.now() - 3600000).toISOString()) };
}
