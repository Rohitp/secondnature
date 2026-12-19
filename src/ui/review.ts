import type { Client, Row } from "@libsql/client";
import { randomUUID } from "node:crypto";
import { decideAdded } from "../store/agent-lessons.js";
import { settings } from "../config.js";
import {
  addEvidence,
  addToOlder,
  createLesson,
  decide,
  dismissEdit,
  getEdit,
  getLesson,
  applyEdit,
} from "../store/lessons.js";
import { syncCursor } from "../deliver/cursor.js";

// Keep reversals local to this server. A second tab or a scan must never be overwritten by Undo.
const reversals = new Map<string, (db: Client) => Promise<void>>();
const related = ["triggers", "evidence", "lesson_questions", "lesson_edits", "lesson_versions"] as const;
async function snapshot(db: Client, id: string) {
  const lesson = await getLesson(db, id);
  const rows = new Map<string, Row[]>();
  for (const table of related)
    rows.set(
      table,
      (await db.execute({ sql: `SELECT * FROM ${table} WHERE lesson_id=? ORDER BY rowid`, args: [id] })).rows,
    );
  return { id, lesson, rows };
}
async function restore(db: Client, before: Awaited<ReturnType<typeof snapshot>>) {
  const { lesson, id, rows } = before;
  for (const table of [...related, "lessons_fts"])
    await db.execute({ sql: `DELETE FROM ${table} WHERE lesson_id=?`, args: [id] });
  if (!lesson) {
    // Preserve references if an agent already saw the separate lesson.
    await db.execute({ sql: "UPDATE lessons SET status='retired' WHERE id=?", args: [id] });
    return;
  }
  const fields = Object.keys(lesson);
  await db.execute({
    sql: `UPDATE lessons SET ${fields.map((k) => k + "=?").join(",")} WHERE id=?`,
    args: [...Object.values(lesson), id],
  });
  await db.execute({ sql: "INSERT INTO lessons_fts (lesson_id,text) VALUES (?,?)", args: [id, lesson.text] });
  for (const [table, list] of rows)
    for (const row of list)
      await db.execute({
        sql: `INSERT INTO ${table} (${Object.keys(row).join(",")}) VALUES (${Object.keys(row)
          .map(() => "?")
          .join(",")})`,
        args: Object.values(row),
      });
}
async function atomic<T>(db: Client, fn: (tx: Client) => Promise<T>) {
  const tx = await db.transaction("write");
  try {
    // The store helpers only use execute, shared by Client and Transaction.
    const result = await fn(tx as unknown as Client);
    await tx.commit();
    return result;
  } finally {
    tx.close();
  }
}
export async function checkBudget(db: Client, global: boolean, repo: string | null, id: string) {
  const cfg = settings();
  const limit = global ? cfg.sharedLessons : cfg.repoLessons;
  const row = (
    await db.execute({
      sql: `SELECT count(*) n FROM lessons WHERE status='live' AND always_on=1 AND off=0 AND id<>? AND ${global ? "scope='global'" : "scope='repo' AND repo_id IS ?"}`,
      args: global ? [id] : [id, repo],
    })
  ).rows[0]!;
  if (Number(row.n) >= limit)
    throw new Error("Every session is full. Change when a lesson is told or raise the budget in Settings.");
}
type Choice = {
  id: string;
  action: "keep" | "drop" | "separate" | "undo";
  edit?: string;
  into?: string;
  text?: string;
  before?: string;
  at?: string;
  route?: string;
  global?: boolean;
  keywords?: string[];
};
export async function review(db: Client, b: Choice) {
  if (b.action === "undo") {
    const revert = reversals.get(b.id);
    if (!revert) throw new Error("That choice can no longer be undone.");
    await atomic(db, revert);
    reversals.delete(b.id);
    await syncCursor(db);
    return { ok: true };
  }
  return withUndo(db, async (tx) => {
    const l = await getLesson(tx, b.id);
    const edit = b.edit ? await getEdit(tx, b.edit) : null;
    const older = b.into ? await getLesson(tx, b.into) : null;
    const target = edit ? l : older;
    if (
      !l ||
      l.id !== b.id ||
      l.status !== (edit ? "live" : "proposed") ||
      (b.edit && (!edit || edit.lesson_id !== l.id || edit.status !== "waiting" || edit.updated_at !== b.at)) ||
      (b.into && (!older || older.status !== "live" || edit)) ||
      (target && target.text !== b.before) ||
      (!edit && b.at !== l.updated_at)
    )
      throw new Error("This suggestion changed. Reload Review to see its words.");
    const before = [await snapshot(tx, l.id)];
    if (older) before.push(await snapshot(tx, older.id));
    const text = b.text?.trim();
    if (b.action === "drop") {
      if (edit) await dismissEdit(tx, edit.id);
      else await decide(tx, l.id, { status: "rejected" });
    } else if ((b.action === "keep" || b.action === "separate") && text) {
      if (b.action === "keep" && edit) {
        await tx.execute({ sql: "UPDATE lesson_edits SET text=? WHERE id=?", args: [text, edit.id] });
        await applyEdit(tx, edit.id);
        await addEvidence(tx, l.id, edit.quotes);
      } else if (b.action === "keep" && older) {
        await addToOlder(tx, l.id, older.id, text);
        // Folding a suggestion must not change when the older lesson is told.
        await tx.execute({
          sql: "DELETE FROM triggers WHERE lesson_id=? AND id NOT IN (SELECT value FROM json_each(?))",
          args: [older.id, JSON.stringify(before[1]!.rows.get("triggers")!.map((r) => r.id))],
        });
        const now = new Date().toISOString();
        await tx.execute({
          sql: "INSERT INTO lesson_edits (id,lesson_id,text,why,quotes,by,status,created_at,updated_at,decided_at) VALUES (?,?,?,?,?,'person','applied',?,?,?)",
          args: [randomUUID(), older.id, text, l.why, JSON.stringify(before[0]!.rows.get("evidence")), now, now, now],
        });
      } else {
        let id = l.id;
        if (edit) {
          await dismissEdit(tx, edit.id);
          id = await createLesson(tx, {
            repo_id: l.repo_id,
            scope: l.scope,
            text,
            source: l.source,
            role: l.role ?? undefined,
            why: edit.why ?? undefined,
            sessions: new Set(edit.quotes.map((q) => q.session)).size,
            status: "live",
            by: "person",
          });
          await addEvidence(tx, id, edit.quotes);
          before.push({ id, lesson: null, rows: new Map() });
        }
        if (b.route === "always") await checkBudget(tx, !!b.global, l.repo_id, id);
        await decide(tx, id, {
          status: "live",
          text,
          global: b.global,
          alwaysOn: b.route === "always",
          triggers: b.route === "keyword" ? b.keywords : [],
        });
      }
    } else throw new Error("Choose what to keep first.");
    return before;
  });
}

export async function reviewAgentLesson(db: Client, id: string, action: "check" | "edit" | "remove", text?: string, at?: string) {
  const result = await withUndo(db, async (tx) => {
    const before = await snapshot(tx, id);
    if (before.lesson?.id !== id) throw new Error("That lesson is gone.");
    await decideAdded(tx, id, action, text, at);
    return [before];
  });
  return { ...result, ok: true, id };
}

async function withUndo(db: Client, change: (tx: Client) => Promise<Awaited<ReturnType<typeof snapshot>>[]>) {
  const token = randomUUID();
  const revert = await atomic(db, async (tx) => {
    const before = await change(tx);
    const signature = async (c: Client) =>
      JSON.stringify(
        await Promise.all(
          before.map(async (x) => {
            const s = await snapshot(c, x.id);
            return [s.lesson, ...s.rows.values()];
          }),
        ),
      );
    const after = await signature(tx);
    return async (c: Client) => {
      if ((await signature(c)) !== after)
        throw new Error("A lesson changed since this choice. Reload Review before making another change.");
      for (const item of before) await restore(c, item);
    };
  });
  reversals.set(token, revert);
  if (reversals.size > 20) reversals.delete(reversals.keys().next().value!);
  await syncCursor(db);
  return { undo: token };
}
