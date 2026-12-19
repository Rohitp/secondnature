import type { Client } from "@libsql/client";
import { getPlan, type PlanItem } from "../plan/plan.js";
import type { Run } from "../workflow/runs.js";
import { plain, presence, roleName } from "./board.js";
import { oneLine } from "../plan/live.js";

/** One line for the branch list: a handoff's "Done:" part (it runs Goal, Done, Decided, Next, Open), else the note's first sentence. */
export const lastLine = (t: string) => {
  const done = t.match(/\bDone:\s*([\s\S]*?)(?=\s+(?:Decided|Next|Open):|$)/)?.[1];
  return oneLine(done || t.replace(/^Goal:\s*/, ""), 160);
};

export async function branches(db: Client, repo: string | null) {
  const {rows} = await db.execute({
    sql: `WITH updates AS (
      SELECT repo_id,branch,created_at at FROM plan_items WHERE status!='removed'
      UNION ALL SELECT repo_id,branch,at FROM plan_notes
      UNION ALL SELECT repo_id,branch,created_at FROM handoffs
      UNION ALL SELECT repo_id,branch,created_at FROM records WHERE removed_at IS NULL AND scope='branch'
    ), notes AS (
      SELECT repo_id,branch,who,tool,text,at FROM plan_notes
      UNION ALL SELECT repo_id,branch,NULL,tool,text,created_at FROM handoffs
    ), ranked AS (
      SELECT *,row_number() OVER (PARTITION BY repo_id,branch ORDER BY at DESC) position
      FROM notes WHERE (? IS NULL OR repo_id=?)
    ), latest AS (
      SELECT repo_id,branch,max(at) at FROM updates WHERE branch IS NOT NULL AND (? IS NULL OR repo_id=?)
      GROUP BY repo_id,branch
    )
    SELECT l.*,
      (SELECT text FROM plan_items WHERE repo_id=l.repo_id AND branch=l.branch AND status='active'
       AND kind='goal' ORDER BY created_at DESC LIMIT 1) goal,
      n.who,n.tool,n.text,n.at note_at
    FROM latest l LEFT JOIN ranked n ON n.repo_id=l.repo_id AND n.branch=l.branch AND n.position=1
    ORDER BY l.at DESC`, args:[repo,repo,repo,repo],
  });
  return rows.map(r => ({...r, goal:r.goal && plain(String(r.goal)), text:r.text && lastLine(plain(String(r.text))),
    who:r.who && roleName(String(r.who))}));
}

export async function branchDetails(db: Client, repo: string, branch: string) {
  const query = async (sql: string) => (await db.execute({sql,args:[repo,branch]})).rows;
  const plan = await getPlan(db,repo,branch);
  const notes = await query("SELECT * FROM plan_notes WHERE repo_id=? AND branch=? ORDER BY at DESC");
  const handoffs = await query("SELECT * FROM handoffs WHERE repo_id=? AND branch=? ORDER BY created_at DESC");
  const authors = await query(`SELECT session,CASE WHEN kind='correction' AND who='engineer' THEN 'You' ELSE who END who,tool FROM records
    WHERE repo_id=? AND branch=? AND session IS NOT NULL AND removed_at IS NULL ORDER BY created_at DESC`);
  const rows = await query(`SELECT data FROM runs WHERE repo_id=? AND EXISTS (
    SELECT 1 FROM json_each(data,'$.sessions') WHERE json_extract(value,'$.branch')=?)
    ORDER BY started_at DESC LIMIT 100`);
  const runs = rows.map(r => JSON.parse(String(r.data)) as Run);
  const agents = await presence(db,repo,runs);
  const sessions = new Map(runs.flatMap(r => r.sessions.map(s => [s.id,s] as const)));
  function source(handoff?: string | null, session?: string | null, person?: number) {
    if (person) return {who:"You"};
    const h = handoffs.find(h => h.id === handoff);
    const sid = session || h?.session;
    const n = notes.find(n => sid ? n.session === sid : handoff === `notes:${repo}@${branch}@${n.at}`);
    const s = sid && sessions.get(String(sid));
    const author = n ?? (sid ? authors.find(a => a.session === sid) : null);
    return { who:author ? roleName(String(author.who)) : s ? roleName(s.role) : handoff?.startsWith("notes:") ? "Agent notes" : null,
      tool:h?.tool || author?.tool || (s ? s.tool : null) };
  }
  const item = (i: PlanItem) => ({...i,text:plain(i.text),...source(i.handoff_id,i.session,i.by_person)});
  const h = handoffs[0];
  return {
    plan:{...plan,goal:plan.goal && item(plan.goal),open:plan.open.map(item),decisions:plan.decisions.map(item),
      status:plan.status && {...plan.status,text:plain(plan.status.text),...source(plan.status.handoff_id,null,plan.status.by_person)}},
    notes:notes.map(n => ({who:roleName(String(n.who)),tool:n.tool,text:plain(String(n.text)),at:n.at})),
    handoff:h && {...source(String(h.id)),text:plain(String(h.text)),at:h.created_at},
    runs:runs.map(r => ({id:r.id,start:r.started_at,end:r.ended_at,agents:r.sessions.length,
      going:agents.some(a => a.run === r.id && a.state !== "done" && a.state !== "quiet") })),
  };
}
