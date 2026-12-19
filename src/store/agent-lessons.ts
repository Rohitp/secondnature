import type { Client, Transaction } from "@libsql/client";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { suggestKeyword } from "../commands/review.js";
import { normalizeLesson } from "../learn/pipeline.js";
import { cosine, type Embed } from "../embed/model.js";
import { addEvidence, CLOSE, createLesson, decide, getLesson, listLessons, proposeEdit, reword, type Quote } from "./lessons.js";

const words = z.string().trim().min(1);
const input = z.object({
  text: words.min(8).max(1000), why: words, quote: z.string().trim().optional(),
  who: words.max(60), role: words.toLowerCase().optional(),
  when: z.enum(["every_session", "keyword", "searched"]), keywords: z.array(words.toLowerCase()).optional(),
  scope: z.enum(["repo", "everywhere"]),
});

async function write<T>(db: Client, fn: (tx: Transaction) => Promise<T>) {
  const tx = await db.transaction("write");
  try {
    const result = await fn(tx);
    await tx.commit();
    return result;
  } finally { tx.close(); }
}

// A fresh installation can have no local model yet. Compare words until vectors are available.
function wordScore(a: string, b: string) {
  const words = (s: string) => new Set(s.toLowerCase().match(/[\p{L}\p{N}_]+/gu));
  const x = words(a), y = words(b);
  return [...x].filter(w => y.has(w)).length / Math.sqrt(x.size * y.size || 1);
}

async function logApplied(tx: Transaction, id: string, text: string, by: string, why?: string, quotes: Quote[] = []) {
  const now = new Date().toISOString();
  await tx.execute({ sql: `INSERT INTO lesson_edits(id,lesson_id,text,by,why,quotes,status,created_at,updated_at,decided_at)
    VALUES (?,?,?,?,?,?,'applied',?,?,?)`, args: [randomUUID(), id, text, by, why ?? null, JSON.stringify(quotes), now, now, now] });
}

/** `quoteSeen`: the quote was found among what the engineer typed in the calling session. Without it the lesson waits. */
export async function addLesson(db: Client, repo: string | null, args: unknown, embed: () => Promise<Embed | null>, tool: string, session: string | null, quoteSeen: (quote: string) => boolean = () => false) {
  const a = input.parse(args);
  const global = a.scope === "everywhere";
  if (!repo && !global) throw new Error("Say which repo the lesson is for.");
  const keywords = a.when === "keyword" ? [...new Set(a.keywords?.length ? a.keywords : [suggestKeyword(a.text)].filter(Boolean))] : [];
  const quotes = a.quote ? [{ quote: a.quote, ts: new Date().toISOString(), tool, session: session ?? randomUUID() }] : [];
  const by = "agent:" + a.who;
  const seen = !!a.quote && quoteSeen(a.quote);
  const where = "(repo_id IS ? OR scope='global') AND status!='fact'";
  // Compute missing vectors outside the write lock. Re-read candidates under lock so concurrent agents share the cap.
  const model = await embed();
  const missing = model ? (await db.execute({ sql: `SELECT text FROM lessons WHERE ${where} AND embedding IS NULL`, args: [repo] })).rows : [];
  const vectors = model ? await model([...new Set([a.text, ...missing.map(r => String(r.text))].map(normalizeLesson))]) : new Map<string, Float32Array>();
  const vector = vectors.get(normalizeLesson(a.text));
  return write(db, async tx => {
    const rows = (await tx.execute({ sql: `SELECT id,text,status,added_by,checked_at,CASE WHEN embedding IS NOT NULL THEN vector_extract(embedding) END v FROM lessons WHERE ${where}`, args: [repo] })).rows;
    const matches = rows.map(r => {
      const other = r.v ? Float32Array.from(JSON.parse(String(r.v))) : vectors.get(normalizeLesson(String(r.text)));
      const score = a.text === r.text ? 1 : vector && other ? cosine(vector, other) : wordScore(a.text, String(r.text));
      return { id: String(r.id), status: r.status, checked: r.added_by !== "agent" || !!r.checked_at, score };
    }).filter(m => m.score >= CLOSE).sort((x, y) => y.score - x.score);
    // Any look-alike of a lesson the engineer turned down waits for them, not only a near-copy.
    const blocked = matches.some(m => ["retired", "rejected"].includes(String(m.status)));
    // Never rewrite an unchecked rule as a way around review of a nearby engineer-kept one.
    const live = matches.find(m => m.status === "live" && m.checked) ?? matches.find(m => m.status === "live");
    const target = live && await getLesson(tx, live.id);
    const reason = !a.quote ? "there is no quote from the engineer"
      : !seen ? "muninn couldn't find the engineer's words in this session"
      : global ? "it would apply in every repo"
      : a.when === "every_session" ? "it would be told every session"
      : a.when === "keyword" && !keywords.length ? "it needs a keyword"
      : blocked ? "it looks like a lesson the engineer rejected or removed" : null;
    if (target) {
      const unchecked = target.added_by === "agent" && !target.checked_at;
      if (unchecked && !reason && target.scope === "repo" && target.role === (a.role ?? null)) {
        await tx.execute({ sql: "UPDATE lessons SET why=? WHERE id=?", args: [a.why, target.id] });
        await reword(tx, target.id, a.text, by, vector);
        await addEvidence(tx, target.id, quotes);
        await logApplied(tx, target.id, a.text, by, a.why, quotes);
        return { id: target.id, message: "Updated the words now because the engineer hasn't checked this agent-added lesson yet. Where it is told stays the same." };
      }
      await proposeEdit(tx, target.id, { text: a.text, why: a.why, by, quotes });
      const explanation = unchecked ? reason ?? "it would change who hears the lesson" : "it is close to a kept lesson";
      return { id: target.id, message: `Waiting for the engineer's approval because ${explanation}. Proposed an edit to that lesson. Where it is told stays the same.` };
    }
    const count = (await tx.execute({ sql: `SELECT count(*) n FROM lessons WHERE repo_id=? AND added_by='agent'
      AND status='live' AND created_at>=?`, args: [repo, new Date(Date.now() - 86400000).toISOString()] })).rows[0]?.n;
    const wait = reason ?? (matches.some(m => m.status === "proposed") ? "a similar lesson is waiting"
      : Number(count) >= 3 ? "agents already added three live lessons here in the last 24 hours" : null);
    const scope = global ? "global" : "repo";
    const id = await createLesson(tx, { repo_id: repo, scope, suggestedScope: scope, suggestedKeywords: keywords, text: a.text,
      source: a.quote ? "own_words" : "inferred", why: a.why, role: a.role, vector, by, agent: a, status: wait ? "proposed" : "live" });
    await addEvidence(tx, id, quotes);
    if (!wait) for (const keyword of keywords) await tx.execute({ sql: "INSERT INTO triggers(id,lesson_id,pattern,created_at) VALUES (?,?,?,?)", args: [randomUUID(), id, keyword, new Date().toISOString()] });
    return { id, message: wait ? `Waiting for the engineer's approval because ${wait}. Nothing reaches an agent until they keep it.`
      : `Added in this repo ${keywords.length ? "when a word comes up (" + keywords.join(", ") + ")" : "only when searched"}. The engineer will check it.` };
  });
}

export async function uncheckedLessons(db: Client, repo: string | null) {
  return (await listLessons(db, { repo, status: "live" })).filter(l => l.added_by === "agent" && !l.checked_at);
}

export async function reviewAdded(db: Client, id: string, action: "check" | "edit" | "remove", text?: string) {
  return write(db, tx => decideAdded(tx, id, action, text));
}

/** The UI also snapshots the lesson for Undo inside this same transaction. */
export async function decideAdded(tx: Pick<Client, "execute">, id: string, action: "check" | "edit" | "remove", text?: string, expected?: string) {
  if (!/^[a-f0-9-]{6,36}$/i.test(id)) throw new Error("Give a lesson id.");
  const l = await getLesson(tx, id);
  if (!l || l.status !== "live" || l.added_by !== "agent" || l.checked_at) throw new Error("That lesson isn't waiting to be checked.");
  if (expected && l.updated_at !== expected) throw new Error("This lesson changed. Reload Review to see its words.");
  if (action === "edit") {
    const wording = words.max(1000).parse(text);
    await decide(tx, l.id, { text: wording });
  } else await decide(tx, l.id, { status: action === "check" ? "live" : "retired" });
  return { ok: true, id: l.id };
}
