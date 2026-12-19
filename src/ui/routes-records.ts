import type { Client } from "@libsql/client";
import { reviewAgentLesson } from "./review.js";
import { uncheckedLessons } from "../store/agent-lessons.js";
import { postedWorking } from "../plan/live.js";
import { records } from "../store/records.js";
import { plain, roleName } from "./board.js";
import type { Handler } from "./server.js";

// Keep the original attribution even after later edits and evidence.
export async function agentSource(db: Client, id: string) {
  return (await db.execute({
    sql: `SELECT l.created_at, e.tool, e.quote FROM lessons l
          LEFT JOIN evidence e ON e.lesson_id=l.id WHERE l.id=? ORDER BY e.rowid LIMIT 1`,
    args: [id],
  })).rows[0];
}

export const routes: Record<string, Handler> = {
  "GET /api/working": async (db, q) => {
    const repo = q.get("repo");
    const ids = repo ? [repo] : (await db.execute("SELECT id FROM repos")).rows.map(r => String(r.id));
    const rows = [];
    for (const id of ids)
      for (const w of await postedWorking(db, id, null)) rows.push({ ...w, repo: id });
    return rows.sort((a, b) => b.at.localeCompare(a.at));
  },
  "GET /api/records": async (db, q) => {
    const repo = q.get("repo");
    if (!repo) throw new Error("Choose a repo.");
    return (await records(db, repo, q.get("branch") || null)).map(r => ({
      ...r, who: r.kind === "correction" && r.who === "engineer" ? "You" : roleName(r.who), text: plain(r.text), why: plain(r.why),
      quote: "quote" in r && r.quote ? plain(String(r.quote)) : null,
    }));
  },
  "GET /api/lessons/added": async (db, q) => {
    const lessons = await uncheckedLessons(db, q.get("repo") || null);
    return Promise.all(lessons.map(async l => ({
      ...l, added: await agentSource(db, l.id),
      triggers: (await db.execute({ sql: "SELECT pattern FROM triggers WHERE lesson_id=?", args: [l.id] })).rows.map(r => r.pattern),
    })));
  },
  "POST /api/lessons/:id/check": (db, q, body) => reviewAgentLesson(db, q.get("id")!, "check", body.text, body.at),
  "POST /api/lessons/:id/remove": (db, q, body) => reviewAgentLesson(db, q.get("id")!, "remove", body.text, body.at),
  "POST /api/lessons/:id/edit": (db, q, body) => reviewAgentLesson(db, q.get("id")!, "edit", body.text, body.at),
};
