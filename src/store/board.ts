import type { Client } from "@libsql/client";
import { randomUUID } from "node:crypto";

export async function answer(db: Client, body: Record<string, unknown>) {
  const field = (key: string) => typeof body?.[key] === "string" ? body[key].trim() : "";
  const text = field("text");
  if (!text || text.length > 8000) throw Error("Choose between 1 and 8,000 characters for the answer.");
  // Copy the recipient and question from the exact note the engineer saw.
  const result = await db.execute({
    sql: `INSERT OR IGNORE INTO answers(id,repo_id,branch,who,session,question,question_at,text,created_at)
          SELECT ?,repo_id,branch,who,session,text,at,?,? FROM plan_notes
          WHERE repo_id=? AND branch=? AND who=? AND state='waiting' AND at=?
          RETURNING id,created_at`,
    args: [randomUUID(), text, new Date().toISOString(), field("repo"), field("branch"), field("who"), field("at")],
  });
  if (!result.rows.length) throw Error("That question changed or already has an answer. Reload the board.");
  return result.rows[0];
}

/** Cheap check hooks run first, so a hook with nothing queued skips the git calls. */
export async function hasPendingAnswers(db: Client) {
  return (await db.execute("SELECT 1 FROM answers WHERE delivered_at IS NULL LIMIT 1")).rows.length > 0;
}

export async function takeAnswers(db: Client, session: string | null, repo: string | null,
  branch: string | null, who: string | null, via: string) {
  const { rows } = await db.execute({
    sql: `UPDATE answers SET delivered_at=?, delivered_via=? WHERE delivered_at IS NULL AND rowid IN (
            SELECT rowid FROM answers WHERE delivered_at IS NULL AND session=?
            UNION ALL
            SELECT rowid FROM answers WHERE delivered_at IS NULL AND session IS NULL
              AND repo_id=? AND branch=? AND who=coalesce(
                ?, (SELECT coalesce(teammate,agent_type) FROM team_events
                    WHERE session=? AND event='TeammateIdle' ORDER BY ts DESC LIMIT 1), ?
              ) COLLATE NOCASE
          ) RETURNING text`,
    args: [new Date().toISOString(), via, session, repo, branch, who === "main" ? null : who, session, who],
  });
  return rows.map(r => "The engineer answered your question: " + r.text).join("\n");
}

export const claimMs = 30 * 60_000;
const cutoff = (at: number) => new Date(at - claimMs).toISOString();
const renewed = "max(claimed_at,coalesce(last_note_at,claimed_at))";

export async function taskAction(db: Client, action: string, repo: string, branch: string,
  session: string, worktree: string | null, args: Record<string, unknown>, now = Date.now()) {
  const field = (key: string) => typeof args[key] === "string" ? args[key].trim() : "";
  const at = new Date(now).toISOString();
  if (action === "claim_task") {
    const title = field("title"), who = field("who");
    if (!title || !who) throw Error("Give the task title and your name or role.");
    const { rows } = await db.execute({
      sql: `INSERT INTO tasks(id,repo_id,branch,title,state,holder,holder_session,worktree,claimed_at,created_at)
            VALUES(?,?,?,?,'claimed',?,?,?,?,?)
            ON CONFLICT(repo_id,branch,title) DO UPDATE SET state='claimed',holder=excluded.holder,
            holder_session=excluded.holder_session,worktree=excluded.worktree,claimed_at=excluded.claimed_at,last_note_at=NULL
            WHERE state='open' OR (state='claimed' AND (${renewed}<=? OR (holder_session=excluded.holder_session AND holder=excluded.holder)))
            RETURNING id`,
      args: [randomUUID(), repo, branch, title, who, session, worktree, at, at, cutoff(now)],
    });
    if (!rows.length) throw Error("That task is already held by another agent or finished.");
    return `Claimed ${title} (id ${rows[0]!.id}). Post a note within 30 min to keep it.`;
  }
  const task = field("task"), note = field(action === "task_note" ? "text" : action === "finish_task" ? "note" : "why");
  if (!task || (action === "task_note" && !note)) throw Error("Give the task id or title and a note when posting progress.");
  const tx = await db.transaction("write");
  try {
    const { rows } = await tx.execute({
      sql: `SELECT id,holder,title FROM tasks WHERE repo_id=? AND (id=? OR (title=? AND branch=?))
            AND holder_session=? AND state='claimed' AND ${renewed}>? ORDER BY id=? DESC LIMIT 1`,
      args: [repo, task, task, branch, session, cutoff(now), task],
    });
    const row = rows[0];
    if (!row) throw Error("You have no current claim on that task. Claim it before changing it.");
    if (note) await tx.execute({ sql: "INSERT INTO task_notes VALUES (?,?,?,?)", args: [row.id!, row.holder!, note, at] });
    const release = action === "release_task", done = action === "finish_task";
    const changes = release ? "state='open',holder=NULL,holder_session=NULL,worktree=NULL,claimed_at=NULL"
      : done ? "state='done',done_at=?" : "state='claimed'";
    await tx.execute({ sql: `UPDATE tasks SET ${changes},last_note_at=coalesce(?,last_note_at) WHERE id=?`,
      args: [...(done ? [at] : []), note ? at : null, row.id!] });
    await tx.commit();
    return `${release ? "Released" : done ? "Finished" : "Updated"} ${row.title}.`;
  } finally { tx.close(); }
}

type TaskRow = {
  repo_id: string; branch: string; title: string; holder: string | null; holder_session: string | null;
  done_at: string | null; claimed_at: string | null; worktree: string | null; status: "claimed" | "expired" | "open" | "done"; thread: string;
};
export async function tasks(db: Client, repo: string | null, now = Date.now()) {
  const midnight = new Date(now);
  midnight.setHours(0, 0, 0, 0);
  const { rows } = await db.execute({
    sql: `SELECT *, CASE WHEN state='claimed' AND ${renewed}<=? THEN 'expired' ELSE state END status,
          (SELECT json_group_array(json_object('who',who,'text',text,'at',at) ORDER BY at)
           FROM task_notes WHERE task_id=tasks.id) thread
          FROM tasks WHERE (? IS NULL OR repo_id=?) AND (done_at IS NULL OR done_at>=?) ORDER BY created_at`,
    args: [cutoff(now), repo, repo, midnight.toISOString()],
  });
  return (rows as unknown as TaskRow[]).map(({ thread, ...row }) => ({
    ...row, notes: JSON.parse(thread) as { who: string; text: string; at: string }[],
  }));
}
