import type { Client } from "@libsql/client";
import { createHash } from "node:crypto";
import { cosine, type Embed } from "../embed/model.js";
import type { Session } from "../logs/types.js";
import { BLOCKED, addEvidence, createLesson, evidenceIndex, lessonVectors, ownerOf, proposeEdit, reword, touchSeen } from "../store/lessons.js";
import { findMoments, type Moment, type Signal } from "./signals.js";
import type { Near, Writer, Written } from "./writer.js";

const NEG = /\b(not|never|don'?t|no|avoid|stop|cannot|won'?t|shouldn'?t|without)\b/i;
export type LearnResult = { moments: Record<string, number>; written: number; discarded: number; newLessons: number; newFacts: number; addedEvidence: number; updated: number; edits: number; dropped: number; skippedNoWriter: number; known: number };
/** Signals that teach how the project works, not how to behave. They're kept as facts: searchable, never reviewed. */
export const FACT_SIGNALS = new Set(["explained", "unanswered"]);
/** Statuses a new moment can add its evidence to: kept or waiting lessons, and facts. */
const ALIVE = ["live", "proposed", "fact"];

export const normalizeLesson = (s: string) => s.toLowerCase().replace(/\W+/g, " ").trim() || s.trim();
/** How many existing lessons the writer sees next to each moment, and how alike they must be to be shown. */
export const NEAR = { count: 5, floor: 0.6 };

export type Candidate = { id: string; status: string; text: string; vector: Float32Array | null; role?: string | null };
/**
 * The lessons most like a piece of text, for the writer to compare with: kept, waiting and turned down. A kept
 * lesson with an edit waiting shows the edit's wording, so a second addition builds on the first. Facts are
 * shown only next to facts.
 */
export async function nearest(db: Client, repo: string, texts: { text: string; fact: boolean; allow?: (c: Candidate) => boolean }[], embed: Embed, pool?: Candidate[]): Promise<Near[][]> {
  if (!texts.length) return [];
  const all = pool ?? (await lessonVectors(db, repo, { withGlobal: true }));
  const pending = new Map((await db.execute("SELECT lesson_id, text FROM lesson_edits WHERE status='waiting'")).rows.map((r) => [String(r.lesson_id), String(r.text)]));
  const vecs = await embed(texts.map((t) => normalizeLesson(t.text)));
  return texts.map((t) => {
    const v = vecs.get(normalizeLesson(t.text));
    if (!v) return [];
    return all.filter((c) => c.vector && (t.fact || c.status !== "fact") && (!t.allow || t.allow(c)))
      .map((c) => ({ c, s: cosine(v, c.vector!) })).filter((x) => x.s >= NEAR.floor).sort((a, b) => b.s - a.s).slice(0, NEAR.count)
      .map(({ c }) => ({ id: c.id, status: c.status, text: pending.get(c.id) ?? c.text, role: c.role ?? null }));
  });
}
/** What a moment is about, for finding lessons like it: what was seen and its first quotes. */
const aboutText = (m: Moment) => [m.text, ...m.quotes.slice(0, 2).map((q) => q.quote)].join(" ").slice(0, 1200);

/** Identifies a moment by its quotes, so the writer's verdict can be remembered. */
export const momentKey = (m: Moment) => createHash("sha1").update(m.signal + "\u0000" + m.quotes.map((q) => `${q.session}\u0000${q.quote}`).sort().join("\u0001")).digest("hex");

/** Finds moments in a repo's sessions and stores new candidates as proposed, and notes as facts. Nothing goes live here. */
export async function learnRepo(db: Client, repo: string, sessions: Session[], deps: { embed: Embed; writer: Writer | null; cutoff: number; minSessions: number; notesPerRun?: number; extra?: Moment[] }): Promise<LearnResult> {
  const found = [...(await findMoments(sessions, deps.embed, { cutoff: deps.cutoff, minSessions: deps.minSessions })), ...(deps.extra ?? [])];
  const res: LearnResult = { moments: {}, written: 0, discarded: 0, newLessons: 0, newFacts: 0, addedEvidence: 0, updated: 0, edits: 0, dropped: 0, skippedNoWriter: 0, known: 0 };
  for (const m of found) res.moments[m.signal] = (res.moments[m.signal] ?? 0) + 1;

  // A moment built from quotes a lesson already holds is that lesson again, however the writer would word it.
  // Add the new evidence there and skip writing. Quotes behind a rejected or retired lesson stay dropped.
  const idx = await evidenceIndex(db, repo);
  const judged = new Set((await db.execute({ sql: "SELECT key FROM judged WHERE repo_id=?", args: [repo] })).rows.map((r) => String(r.key)));
  const moments: Moment[] = [];
  let notes = 0;
  // Newest first, so the note limit keeps recent explanations. Older ones come in later runs.
  for (const m of [...found].sort((a, b) => b.last.localeCompare(a.last))) {
    if (judged.has(momentKey(m))) continue;
    const owner = ownerOf(idx, m.quotes);
    if (!owner) {
      if (m.signal === "explained" && (!deps.writer || notes++ >= (deps.notesPerRun ?? 30))) continue;
      moments.push(m); continue;
    }
    res.known++;
    if (ALIVE.includes(owner.status)) { await addEvidence(db, owner.id, m.quotes); await touchSeen(db, owner.id, m.sessions, m.last); }
    else res.dropped++;
  }

  // Repeats keep the engineer's words without a writer. The other signals need one.
  let texts: Written[];
  // The writer sees the lessons nearest each moment, so it can add to one instead of writing a near copy.
  const near = deps.writer && moments.length ? await nearest(db, repo, moments.map((m) => ({ text: aboutText(m), fact: FACT_SIGNALS.has(m.signal) })), deps.embed) : undefined;
  if (!moments.length) texts = [];
  else if (deps.writer && (texts = await deps.writer.write(moments, near).catch((e) => { if (e?.name === "AiUnavailable") return null as unknown as Written[]; throw e; }))) {
    res.written = texts.filter(Boolean).length;
    res.discarded = texts.filter((t) => !t).length;
    const at = new Date().toISOString();
    for (const [i, t] of texts.entries()) if (!t) await db.execute({ sql: "INSERT OR REPLACE INTO judged (repo_id,key,verdict,at) VALUES (?,?,'noise',?)", args: [repo, momentKey(moments[i]!), at] });
  } else {
    // No writer, or it ran out of usage: repeats keep your words; the rest wait for a later scan (nothing is marked as noise).
    texts = moments.map((m) => (m.signal === "repeat" ? { text: m.text, scope: "repo" } : null));
    res.skippedNoWriter = moments.filter((m) => m.signal !== "repeat").length;
  }
  const existing = await lessonVectors(db, repo);
  const by = deps.writer ? `learn:${deps.writer.name}` : "learn";
  // The writer said a moment adds to, or is already said by, a lesson it was shown. Turned-down lessons block it.
  const statusOf = new Map(existing.map((e) => [e.id, e]));
  for (const [i, t] of texts.entries()) {
    if (!t?.target || t.decision === "new") continue;
    const m = moments[i]!; texts[i] = null;
    const into = statusOf.get(t.target) ?? (await db.execute({ sql: "SELECT id,status,text,role FROM lessons WHERE id=?", args: [t.target] })).rows.map((r) => ({ id: String(r.id), status: String(r.status), text: String(r.text), role: r.role == null ? null : String(r.role), vector: null }))[0];
    if (!into || into.status === "rejected" || into.status === "retired") { res.dropped++; continue; }
    // A lesson for another role is a different lesson: each role is told only its own.
    if ((into.role ?? null) !== (m.role ?? null)) { texts[i] = { ...t, decision: "new", target: undefined, text: t.text || m.text }; continue; }
    await addEvidence(db, into.id, m.quotes); await touchSeen(db, into.id, m.sessions, m.last);
    if (m.wasted) await db.execute({ sql: "UPDATE lessons SET wasted_tokens=max(coalesce(wasted_tokens,0),?) WHERE id=?", args: [m.wasted, into.id] });
    if (t.decision !== "update" || !t.text || t.text === into.text) { res.addedEvidence++; continue; }
    // Nobody kept it yet: take the fuller wording now. Kept: the engineer sees it as a before and after.
    if (into.status === "live") { await proposeEdit(db, into.id, { text: t.text, why: t.why, quotes: m.quotes, by }); res.edits++; }
    else { const v = (await deps.embed([normalizeLesson(t.text)])).get(normalizeLesson(t.text)); await reword(db, into.id, t.text, by, v); into.text = t.text; if (v) into.vector = v; res.updated++; }
  }
  const kept: { m: Moment; text: string; scope: string; keywords?: string[]; why?: string; vector: Float32Array }[] = [];
  const vectors = await deps.embed(texts.flatMap((t) => (t ? [normalizeLesson(t.text)] : [])));
  moments.forEach((m, i) => { const t = texts[i]; if (t) kept.push({ m, text: t.text, scope: t.scope, keywords: t.keywords, why: t.why, vector: vectors.get(normalizeLesson(t.text))! }); });

  for (const k of kept) {
    const neg = NEG.test(k.text);
    const blocked = existing.find((e) => e.vector && ["rejected", "retired"].includes(e.status) && cosine(e.vector, k.vector) >= BLOCKED);
    if (blocked) { res.dropped++; continue; }
    // The same advice for two roles is two lessons: each role is told only its own.
    const fact = FACT_SIGNALS.has(k.m.signal);
    // A fact can add to a fact; a rule only to a kept or waiting rule.
    const same = existing.find((e) => e.vector && (fact ? ALIVE : ["proposed", "live"]).includes(e.status) && (e.role ?? null) === (k.m.role ?? null) && cosine(e.vector, k.vector) >= deps.cutoff && NEG.test(e.text) === neg);
    if (same) {
      await addEvidence(db, same.id, k.m.quotes); await touchSeen(db, same.id, k.m.sessions, k.m.last);
      if (k.why) await db.execute({ sql: "UPDATE lessons SET why=? WHERE id=? AND why IS NULL", args: [k.why, same.id] });
      // Seen again: keep the larger measure (a session still running is read again as it grows, so adding would count twice).
      if (k.m.wasted) await db.execute({ sql: "UPDATE lessons SET wasted_tokens=max(coalesce(wasted_tokens,0),?) WHERE id=?", args: [k.m.wasted, same.id] });
      res.addedEvidence++; continue;
    }
    const source = k.m.signal === "repeat" && !deps.writer ? "own_words" : "inferred";
    const id = await createLesson(db, { repo_id: repo, text: k.text, source, signal: k.m.signal, suggestedScope: k.scope, kind: fact ? "note" : "rule", suggestedKeywords: k.keywords, status: fact ? "fact" : "proposed", sessions: k.m.sessions, last_seen: k.m.last, vector: k.vector, by, wasted: k.m.wasted, why: k.why, role: k.m.role });
    await addEvidence(db, id, k.m.quotes);
    existing.push({ id, status: fact ? "fact" : "proposed", text: k.text, vector: k.vector, role: k.m.role ?? null });
    if (fact) res.newFacts++; else res.newLessons++;
  }
  return res;
}

/** Top candidates, with no one signal taking more than half. */
export function pickToShow<T extends { signal: string | null }>(ranked: T[], limit: number): T[] {
  const cap = Math.ceil(limit / 2); const used: Record<string, number> = {}; const out: T[] = [];
  for (const l of ranked) {
    const s = l.signal ?? "manual";
    if ((used[s] ?? 0) >= cap || out.length >= limit) continue;
    used[s] = (used[s] ?? 0) + 1; out.push(l);
  }
  return out;
}
export type { Signal };
