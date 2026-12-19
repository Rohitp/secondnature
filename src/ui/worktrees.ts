import { agentName } from "../actor.js";
import type { Client } from "@libsql/client";
import { basename, sep } from "node:path";
import { createHash } from "node:crypto";
import { liveAgents, NOTE_MS, rootsOf } from "../plan/live.js";
import { spanOf } from "../logs/types.js";
import { changedSince, listWorktrees, removeCommand, type Worktree } from "../repo/worktrees.js";
import { insertRecord } from "../store/records.js";
import { roleOf, type Run } from "../workflow/runs.js";
import { plain, roleName } from "./board.js";

type Activity = { at: string; role: string; tool: string };
type Tree = Worktree & { repo: string; off: string | null; agent: Activity | null; command: string | null };
type Change = { tree: Tree; dirty: boolean };

function warning(a: Change, b: Change, file: string) {
  if (a.dirty && !b.dirty) [a,b] = [b,a];
  const { repo, off, branch, base } = a.tree;
  const target = off || b.tree.off || branch || b.tree.branch || base;
  const name = (t: Tree) => t.agent && !["agent","side session"].includes(t.agent.role) ? t.agent.role : t.main ? "main checkout" : plain(basename(t.path));
  const first = name(a.tree), second = name(b.tree);
  const label = (t: Tree) => t.agent && !["agent","side session"].includes(t.agent.role)
    ? agentName(t.agent.role, t.agent.tool) : agentName(null, t.agent?.tool) + " in the " + name(t) + " worktree";
  const id = createHash("sha256").update(JSON.stringify([repo,target,a.tree.path,b.tree.path,file,first,second,a.dirty,b.dirty])).digest("hex");
  return { id, repo, branch: target, file: plain(file), first: label(a.tree), second: label(b.tree), previousOrder: orderText({first: "the " + first, second: "the " + second}), firstDirty: a.dirty, secondDirty: b.dirty, paths: [a.tree.path, b.tree.path] };
}

export async function clashes(trees: Tree[]) {
  // Only live worktrees: an agent worked there in the last day. Ones left behind show as leftovers instead.
  const live = trees.filter(t => t.agent);
  // The default branch moving on isn't a clash: that's "behind main". Only its uncommitted changes count.
  const own = (t: Tree, other: Tree) => (t.branch && t.branch === t.base) || (t.sha && t.sha === other.sha) ? Promise.resolve([] as string[])
    : t.sha && other.sha ? changedSince(t.path, t.sha, other.sha) : Promise.resolve(null);
  // Submit independent comparisons together. The Git queue caps the process count.
  const pairs = live.flatMap((a, i) => live.slice(i + 1).filter(b => a.repo === b.repo).map(b => ({ a, b })));
  const result = await Promise.all(pairs.map(async ({ a, b }) => {
    // Compare each side from where the two split, so history both share (the work branch they started from) isn't a clash.
    const [ac, bc] = await Promise.all([own(a, b), own(b, a)]);
    const aDirty = new Set(a.uncommitted), bDirty = new Set(b.uncommitted);
    const aFiles = new Set([...aDirty, ...(ac ?? a.committed ?? [])]);
    const common = [...new Set([...bDirty, ...(bc ?? b.committed ?? [])])].filter(f => aFiles.has(f)).sort();
    if (!common.length) return null;
    // One decision covers the pair even when they share many files.
    const file = common[0]!;
    return { ...warning({ tree: a, dirty: aDirty.has(file) }, { tree: b, dirty: bDirty.has(file) }, file), count: common.length };
  }));
  return result.filter(c => c !== null);
}

async function forRepo(db: Client, repo: string): Promise<Tree[]> {
  const roots = await rootsOf(db, repo);
  const trees = [...new Map((await Promise.all(roots.map(listWorktrees))).flat().map(t => [t.path,t])).values()];
  if (!trees.length) return [];
  const now = Date.now(), since = new Date(now - NOTE_MS).toISOString();
  const agents = new Map<string, Activity>();
  const assign = (tree: Worktree | undefined, at: string, role: string, tool: string) => {
    if (!tree || !at || at < since) return;
    const prev = agents.get(tree.path);
    if (!prev || prev.at < at) agents.set(tree.path, { at, role: roleName(role), tool });
  };
  const notes = (await db.execute({sql: "SELECT * FROM plan_notes WHERE repo_id=? AND at>=? ORDER BY at DESC",args:[repo,since]})).rows;
  const match = (folder: string | null, branch: string | null) =>
    trees.find(t => folder && (t.path === folder || basename(t.path) === folder)) ||
    trees.find(t => branch && t.branch === branch);
  const folders = [...new Set([...roots,...trees.map(t => t.path)])];
  const { live, recent } = liveAgents(repo, folders, now);
  const byDepth = [...trees].sort((a,b) => b.path.length - a.path.length);
  const locations = new Map<string, Worktree>();
  for (const s of recent.values()) {
    const t = byDepth.find(t => s.cwd === t.path || s.cwd.startsWith(t.path + sep));
    if (t) locations.set(s.id,t);
    const n = notes.find(n => n.session === s.id);
    assign(t, live.find(l => l.session.id === s.id)?.last || spanOf(s).end, n ? String(n.who) : roleOf(s), s.tool);
  }
  for (const n of notes) {
    const tree = locations.get(String(n.session)) ?? match(n.worktree as string, n.branch as string);
    assign(tree, String(n.at), String(n.who), String(n.tool || ""));
  }
  const runs = await db.execute({sql:"SELECT data FROM runs WHERE repo_id=? AND ended_at>=?",args:[repo,since]});
  for (const r of runs.rows) for (const s of (JSON.parse(String(r.data)) as Run).sessions)
    if (!s.parent_session) assign(locations.get(s.id) ?? match(s.worktree,s.branch),s.ended_at,s.role,s.tool);
  return trees.map(t => {
    const agent = agents.get(t.path) ?? null;
    // Git lists checkouts, not branch ancestry. Prefer the shared branch named in an agent note.
    const shared = notes.find(n => n.branch !== t.branch && (locations.get(String(n.session)) === t || n.worktree === basename(t.path)));
    const parent = shared ? String(shared.branch) : trees.find(x => x.path === t.checkout)?.branch;
    const off = !t.main && parent && parent !== t.branch ? parent : null;
    const leftover = !t.main && !agent && (t.uncommitted?.length || t.ahead);
    return { ...t, repo, agent, off, command: leftover ? removeCommand(t.path) : null };
  });
}

export async function worktrees(db: Client, repo: string | null) {
  const ids = (await db.execute({sql:"SELECT id FROM repos WHERE excluded=0 AND (? IS NULL OR id=?) ORDER BY id",args:[repo,repo]})).rows;
  const trees = (await Promise.all(ids.map(r => forRepo(db,String(r.id))))).flat();
  const found = await clashes(trees);
  // A merge order already sent stays sent after a reload.
  const sent = (await db.execute("SELECT repo_id,branch,text FROM records WHERE kind='decision' AND removed_at IS NULL AND text LIKE 'Merge %'")).rows;
  return { trees, clashes: found.map(({previousOrder, ...c}) => ({ ...c,
    sent: sent.some(r => r.repo_id === c.repo && r.branch === c.branch && (r.text === orderText(c) || r.text === previousOrder)) })) };
}

const orderText = (c: { first: string; second: string }) => `Merge ${c.first}'s change first, then ${c.second}'s.`;

export async function mergeOrder(db: Client, repo: string, id: string) {
  if (!repo || !id) throw new Error("Choose a clash.");
  const c = (await worktrees(db,repo)).clashes.find(c => c.id === id);
  if (!c?.branch) throw new Error("That clash has changed. Reload the page.");
  await insertRecord(db,repo,c.branch,{
    kind:"decision", who:"the engineer", roles:["coordinator"],
    text:orderText(c),
    why:`Both changed ${c.file.slice(0,900)}. Merging both may clash.`,
  },"muninn",null);
  return { sent: true, branch: c.branch };
}
