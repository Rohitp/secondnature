import type { Client } from "@libsql/client";
import { listRuns } from "../workflow/runs.js";
import { addEvidence, createLesson } from "../store/lessons.js";
import { insertRecord } from "../store/records.js";

export async function recentSessions(db: Client, repo: string | null) {
  // Each run ends with its last session, so only the last three runs can contribute.
  const runs = await listRuns(db, { repo, byEnd: true, limit: 3 });
  const recent = runs.flatMap(r => r.sessions.map(s => ({ s, repo: r.repo_id, run: r.id })))
    .sort((a, b) => b.s.ended_at.localeCompare(a.s.ended_at)).slice(0, 3);
  return Promise.all(recent.map(async ({ s, repo, run }) => {
    // Plan notes are replaced per author and branch. Don't borrow one from a later session.
    const row = (await db.execute({
      sql: `SELECT (SELECT text FROM handoffs WHERE session=? AND repo_id=?) handoff,
        (SELECT text FROM plan_notes WHERE repo_id=? AND branch=? AND who=? COLLATE NOCASE
          AND julianday(at) BETWEEN julianday(?) AND julianday(?) ORDER BY at DESC LIMIT 1) note,
        (SELECT count(DISTINCT lesson_id) FROM deliveries WHERE session=? AND outcome='sent') told`,
      args: [s.id, repo, repo, s.branch, s.role, s.started_at, s.ended_at, s.id],
    })).rows[0]!;
    const lines = String(row.handoff ?? "").split(/\r?\n/).map(line => line.trim()).filter(Boolean);
    const done = lines.find(line => /^Done:\s*\S/i.test(line))?.replace(/^Done:\s*/i, "");
    const summary = (done || String(row.note ?? "").trim() || lines[0] || "no summary yet").replace(/\s+/g, " ");
    const role = [s.role, s.title].find(name => name && !/^(main$|local-agent-mode-|mcp__)/i.test(name)) || "session";
    // Only project display fields. In particular, task contains the raw agent brief.
    return { id: s.id, role, summary: summary.length > 180 ? summary.slice(0, 179) + "…" : summary,
      tool: s.tool, repo, run, ended_at: s.ended_at, told: Number(row.told) };
  }));
}

export async function correctSession(db: Client, session: string, body: { text?: unknown; step?: unknown }) {
  const text = typeof body?.text === "string" ? body.text.trim() : "";
  if (!text || text.length > 1000) throw new Error("Choose between 1 and 1,000 characters for the lesson.");
  const step = body.step;
  if (step !== undefined && !(typeof step === "string" && step.trim()) && !Number.isSafeInteger(step))
    throw new Error("That step needs a name or number.");
  const tx = await db.transaction("write");
  try {
    const row = (await tx.execute({
      sql: `SELECT r.repo_id, json_extract(s.value,'$.tool') tool,
        coalesce(json_extract(s.value,'$.branch'), h.branch, 'unknown') branch
        FROM runs r, json_each(r.data,'$.sessions') s
        LEFT JOIN handoffs h ON h.session=? AND h.repo_id=r.repo_id
        WHERE json_extract(s.value,'$.id')=? ORDER BY r.ended_at DESC LIMIT 1`,
      args: [session, session],
    })).rows[0];
    if (!row) throw new Error("That session could not be found.");
    const repo = String(row.repo_id), tool = String(row.tool), ts = new Date().toISOString();
    const why = "The engineer said the agent got this wrong.";
    const record = await insertRecord(tx, repo, String(row.branch), {
      kind: "correction", text, why, who: "engineer", quote: step === undefined ? undefined : String(step),
    }, tool, session);
    const lessonId = await createLesson(tx, { repo_id: repo, text, why, source: "manual",
      signal: "engineer_correction", status: "proposed", sessions: 1, last_seen: ts, by: "person" });
    await addEvidence(tx, lessonId, [{ tool, session, ts, quote: text }]);
    await tx.commit();
    return { recordId: record.id, lessonId };
  } finally { tx.close(); }
}
