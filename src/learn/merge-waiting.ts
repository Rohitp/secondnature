import type { Client } from "@libsql/client";
import type { Embed } from "../embed/model.js";
import { getLesson, lessonVectors, mergeInto, proposeEdit, reword } from "../store/lessons.js";
import { nearest } from "./pipeline.js";
import type { Moment, Signal } from "./signals.js";
import type { Writer } from "./writer.js";

/** What the merge pass did with one waiting suggestion that it folded into another lesson. */
export type Merged = { id: string; text: string; into: string; intoText: string; intoStatus: string; how: "covered" | "reworded" | "edit" | "blocked"; newText?: string };
export type MergeReport = { repo: string; checked: number; merged: Merged[]; stays: number; noise: number };

const norm = (s: string) => s.toLowerCase().replace(/\W+/g, " ").trim();

/**
 * The one-time pass over suggestions already waiting: the same decision new moments get on arrival (new, adds to
 * a lesson, already covered, noise), so near copies collapse into one. Each suggestion is compared with kept and
 * turned-down lessons and with suggestions older than it, so of two alike the older stays. A suggestion the writer
 * calls noise is left for the engineer. With dryRun nothing is written.
 */
export async function mergeWaiting(db: Client, repo: string, writer: Writer, embed: Embed, opts: { dryRun?: boolean } = {}): Promise<MergeReport> {
  const waiting = (await db.execute({ sql: "SELECT id,text,signal,why,role,sessions,last_seen,created_at FROM lessons WHERE repo_id=? AND status='proposed' ORDER BY created_at, id", args: [repo] })).rows;
  const report: MergeReport = { repo, checked: waiting.length, merged: [], stays: 0, noise: 0 };
  if (!waiting.length) return report;
  const created = new Map(waiting.map((w) => [String(w.id), String(w.created_at)]));
  const pool = await lessonVectors(db, repo, { withGlobal: true });
  const near = await nearest(db, repo, waiting.map((w) => ({
    text: String(w.text), fact: false,
    // Older waiting suggestions only, and never itself: of two alike, the older one stays.
    allow: (c) => c.id !== String(w.id) && (c.status !== "proposed" || (created.get(c.id) ?? "") < String(w.created_at)),
  })), embed, pool);
  const moments: Moment[] = [];
  for (const w of waiting) {
    const quotes = (await db.execute({ sql: "SELECT tool,session,seen_at ts,quote FROM evidence WHERE lesson_id=? ORDER BY seen_at DESC LIMIT 6", args: [String(w.id)] })).rows.map((q) => ({ tool: String(q.tool), session: String(q.session), ts: String(q.ts), quote: String(q.quote) }));
    moments.push({ signal: (w.signal ? String(w.signal) : "stated") as Signal, text: String(w.text), quotes, context: w.why ? `Why it was suggested: ${String(w.why)}` : undefined, sessions: Number(w.sessions ?? 1), days: 1, wordings: 1, tools: [...new Set(quotes.map((q) => q.tool))], last: String(w.last_seen ?? ""), ...(w.role ? { role: String(w.role) } : {}) });
  }
  const written = await writer.write(moments, near, { waiting: true });
  const into = new Map<string, string>(); // merged in this pass → where it went
  const final = (id: string) => { let x = id; for (let n = 0; into.has(x) && n < 20; n++) x = into.get(x)!; return x; };
  for (const [i, t] of written.entries()) {
    const w = waiting[i]!; const id = String(w.id);
    if (!t) { report.noise++; continue; }
    if (!t.target || t.decision === "new") { report.stays++; continue; }
    const target = await getLesson(db, final(t.target));
    if (!target || target.id === id || (target.role ?? null) !== (w.role == null ? null : String(w.role))) { report.stays++; continue; }
    const by = `learn:merge:${writer.name}`;
    const base = { id, text: String(w.text), into: target.id, intoText: target.text, intoStatus: target.status };
    if (target.status === "rejected" || target.status === "retired") {
      report.merged.push({ ...base, how: "blocked" });
      if (!opts.dryRun) await mergeInto(db, id, target.id, by);
    } else if (t.decision === "update" && t.text && t.text !== target.text) {
      const how = target.status === "live" ? "edit" : "reworded";
      report.merged.push({ ...base, how, newText: t.text });
      if (!opts.dryRun) {
        if (how === "edit") await proposeEdit(db, target.id, { text: t.text, why: w.why == null ? null : String(w.why), quotes: moments[i]!.quotes, by });
        else await reword(db, target.id, t.text, by, (await embed([norm(t.text)])).get(norm(t.text)));
        await mergeInto(db, id, target.id, by);
      }
    } else {
      report.merged.push({ ...base, how: "covered" });
      if (!opts.dryRun) await mergeInto(db, id, target.id, by);
    }
    into.set(id, target.id);
  }
  return report;
}

/** The report in words, one merged suggestion per line. */
export function mergeReportLines(r: MergeReport, dryRun: boolean): string[] {
  const clip = (s: string, n = 90) => { const t = s.replace(/\s+/g, " "); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
  const HOW = { covered: "already said by", reworded: "added to (new wording below)", edit: "suggested as an edit to kept lesson", blocked: "same as a lesson you turned down:" };
  const out = [`${r.repo}: ${r.checked} waiting, ${dryRun ? "would merge" : "merged"} ${r.merged.length}; ${r.stays} stay as they are${r.noise ? `, ${r.noise} your Claude calls noise (left for you to decide)` : ""}.`];
  for (const m of r.merged) {
    out.push(`  ${m.id.slice(0, 8)} "${clip(m.text)}"`, `    ${HOW[m.how]} ${m.into.slice(0, 8)} (${m.intoStatus === "live" ? "kept" : m.intoStatus === "proposed" ? "waiting" : "turned down"}) "${clip(m.intoText)}"`);
    if (m.newText) out.push(`    new wording: "${clip(m.newText, 240)}"`);
  }
  return out;
}
