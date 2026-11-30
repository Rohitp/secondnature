import { beforeEach, describe, expect, it } from "vitest";
import { callTool } from "../src/mcp/server.js";
import { mergeReportLines, mergeWaiting } from "../src/learn/merge-waiting.js";
import { learnRepo } from "../src/learn/pipeline.js";
import type { Moment } from "../src/learn/signals.js";
import { buildPrompt, parseReply, type Near, type Writer, type Written } from "../src/learn/writer.js";
import { openDb } from "../src/store/db.js";
import { addEvidence, applyEdit, createLesson, decide, dismissEdit, ensureRepo, getLesson, listLessons, waitingEdits } from "../src/store/lessons.js";
import { fakeEmbed, useHome } from "./helpers.js";

const repo = "shop";
const vec = async (t: string) => (await fakeEmbed([t.toLowerCase().replace(/\W+/g, " ").trim()])).values().next().value!;
const quote = (session: string, q: string) => ({ tool: "claude-code", session, ts: "2026-11-20T10:00:00.000Z", quote: q });
const moment = (text: string, q: string, signal: Moment["signal"] = "stated"): Moment => ({ signal, text, quotes: [quote("s9", q)], sessions: 1, days: 1, wordings: 1, tools: ["claude-code"], last: "2026-11-20T10:00:00.000Z" });
async function lesson(text: string, status: "live" | "proposed" | "rejected") {
  const db = await openDb();
  const id = await createLesson(db, { repo_id: repo, text, source: "inferred", signal: "stated", status, vector: await vec(text), by: "t" });
  await addEvidence(db, id, [quote("s1", text)]);
  return id;
}
/** A writer that answers each moment with the decision it's given, and records what it was shown. */
function writer(answer: (m: Moment, near: Near[]) => Written) {
  const seen: Near[][] = [];
  const w: Writer = { name: "fake", write: async (ms, near) => { seen.push(...(near ?? ms.map(() => []))); return ms.map((m, i) => answer(m, near?.[i] ?? [])); } };
  return { w, seen };
}
const RUN = "Run the linter with pnpm lint before every push to main.";

beforeEach(async () => { useHome(); await ensureRepo(await openDb(), repo, "/x"); });

describe("the writer's decision", () => {
  it("shows the nearest lessons by short id, and reads back only ids it showed", () => {
    const near: Near[][] = [[{ id: "abcdef1234567890", text: "Run the linter", status: "rejected" }]];
    const p = buildPrompt([moment("lint first", "lint first")], near);
    expect(p).toContain('"id": "abcdef12"'); expect(p).toContain('"status": "turned down"');
    const r = (j: object[]) => parseReply(JSON.stringify(j), 1, near)[0];
    expect(r([{ i: 0, decision: "covered", id: "abcdef12" }])).toMatchObject({ decision: "covered", target: "abcdef1234567890" });
    expect(r([{ i: 0, decision: "update", id: "abcdef12", lesson: "Run the linter, then the tests." }])).toMatchObject({ decision: "update", target: "abcdef1234567890", text: "Run the linter, then the tests." });
    expect(r([{ i: 0, decision: "update", id: "zzzzzzzz", lesson: "Run the linter." }])).toEqual({ scope: "repo", text: "Run the linter." });
    expect(r([{ i: 0, decision: "noise", lesson: "x" }])).toBeNull();
    // Replies in the old shape still work: a lesson is new.
    expect(r([{ i: 0, lesson: "Run the linter." }])).toEqual({ scope: "repo", text: "Run the linter." });
  });
});

describe("merge on arrival", () => {
  it("covered: adds evidence to the lesson, makes no new card", async () => {
    const db = await openDb(); const id = await lesson(RUN, "proposed");
    const { w, seen } = writer((_m, near) => ({ text: "", scope: "repo", decision: "covered", target: near[0]!.id }));
    const r = await learnRepo(db, repo, [], { embed: fakeEmbed, writer: w, cutoff: 0.95, minSessions: 3, extra: [moment("run the linter with pnpm lint before push", "lint before push please")] });
    expect(seen[0]!.map((n) => n.id)).toEqual([id]);
    expect(r).toMatchObject({ newLessons: 0, addedEvidence: 1 });
    expect((await listLessons(db, { repo })).length).toBe(1);
    expect((await db.execute({ sql: "SELECT count(*) n FROM evidence WHERE lesson_id=?", args: [id] })).rows[0]!.n).toBe(2);
  });
  it("update on a waiting suggestion: takes the fuller wording at once", async () => {
    const db = await openDb(); const id = await lesson(RUN, "proposed");
    const { w } = writer((_m, near) => ({ text: `${RUN} Fix what it reports before pushing.`, scope: "repo", decision: "update", target: near[0]!.id }));
    const r = await learnRepo(db, repo, [], { embed: fakeEmbed, writer: w, cutoff: 0.95, minSessions: 3, extra: [moment("run the linter with pnpm lint before push", "lint errors again")] });
    expect(r).toMatchObject({ newLessons: 0, updated: 1, edits: 0 });
    expect((await getLesson(db, id))!.text).toBe(`${RUN} Fix what it reports before pushing.`);
  });
  it("update on a kept lesson: an edit waits for the engineer, and agents keep the old words until it's applied", async () => {
    const db = await openDb(); const id = await lesson(RUN, "live");
    const after = `${RUN} Fix what it reports before pushing.`;
    const { w } = writer((_m, near) => ({ text: after, scope: "repo", decision: "update", target: near[0]!.id, why: "Lint failed in CI twice." }));
    const r = await learnRepo(db, repo, [], { embed: fakeEmbed, writer: w, cutoff: 0.95, minSessions: 3, extra: [moment("run the linter with pnpm lint before push", "lint errors again")] });
    expect(r).toMatchObject({ newLessons: 0, edits: 1 });
    expect((await getLesson(db, id))!.text).toBe(RUN);
    const [e] = await waitingEdits(db, repo);
    expect(e).toMatchObject({ lesson_id: id, before: RUN, text: after, why: "Lint failed in CI twice." });
    expect(e!.quotes.map((q) => q.quote)).toEqual(["lint errors again"]);
    // It shows to agents reviewing, and is reviewed by its own id.
    expect(await callTool(db, "list_lessons", { repo, waiting: true }, async () => fakeEmbed)).toContain(`After: ${after}`);
    await applyEdit(db, e!.id);
    expect((await getLesson(db, id))!).toMatchObject({ text: after, status: "live", edited_by_person: 1 });
    expect(await waitingEdits(db, repo)).toEqual([]);
  });
  it("a second addition to a kept lesson builds on the waiting edit instead of adding another", async () => {
    const db = await openDb(); const id = await lesson(RUN, "live");
    let n = 0;
    const { w, seen } = writer((_m, near) => ({ text: `${RUN} Addition ${++n}.`, scope: "repo", decision: "update", target: near[0]!.id }));
    await learnRepo(db, repo, [], { embed: fakeEmbed, writer: w, cutoff: 0.95, minSessions: 3, extra: [moment("run the linter with pnpm lint before push", "first")] });
    await learnRepo(db, repo, [], { embed: fakeEmbed, writer: w, cutoff: 0.95, minSessions: 3, extra: [moment("run the linter with pnpm lint before push", "second")] });
    expect(seen[1]![0]!.text).toBe(`${RUN} Addition 1.`);
    const edits = await waitingEdits(db, repo);
    expect(edits.map((e) => [e.lesson_id, e.text, e.quotes.length])).toEqual([[id, `${RUN} Addition 2.`, 2]]);
    await dismissEdit(db, edits[0]!.id);
    expect((await getLesson(db, id))!.text).toBe(RUN);
  });
  it("a look-alike of a turned-down lesson stays out", async () => {
    const db = await openDb(); await lesson(RUN, "rejected");
    const { w } = writer((_m, near) => ({ text: "", scope: "repo", decision: "covered", target: near[0]!.id }));
    const r = await learnRepo(db, repo, [], { embed: fakeEmbed, writer: w, cutoff: 0.95, minSessions: 3, extra: [moment("run the linter with pnpm lint before push", "lint")] });
    expect(r).toMatchObject({ dropped: 1, newLessons: 0 });
    expect(await listLessons(db, { repo, status: "proposed" })).toEqual([]);
  });
  it("new: a card as before", async () => {
    const db = await openDb(); await lesson(RUN, "live");
    const { w } = writer(() => ({ text: "Use the staging database for migration tests.", scope: "repo", decision: "new" }));
    const r = await learnRepo(db, repo, [], { embed: fakeEmbed, writer: w, cutoff: 0.95, minSessions: 3, extra: [moment("use staging db for migrations", "staging db")] });
    expect(r).toMatchObject({ newLessons: 1 });
  });
});

describe("the merge pass over waiting suggestions", () => {
  it("folds the newer of two alike into the older, and changes nothing on a dry run", async () => {
    const db = await openDb();
    const older = await lesson(RUN, "proposed");
    await new Promise((r) => setTimeout(r, 5));
    const newer = await lesson("Before every push to main run the linter with pnpm lint.", "proposed");
    const kept = await lesson("Explain new names in plain words the first time.", "live");
    const { w, seen } = writer((m, near) => (m.text.startsWith("Before") ? { text: "", scope: "repo", decision: "covered", target: near[0]!.id } : { text: m.text, scope: "repo", decision: "new" }));
    const dry = await mergeWaiting(db, repo, w, fakeEmbed, { dryRun: true });
    // The older one is compared only with kept and turned-down lessons; the newer one also with the older.
    expect(seen[0]!.map((n) => n.id)).not.toContain(newer);
    expect(seen[1]!.map((n) => n.id)).toContain(older);
    expect(dry.merged.map((m) => [m.id, m.into, m.how])).toEqual([[newer, older, "covered"]]);
    expect((await listLessons(db, { repo, status: "proposed" })).length).toBe(2);
    expect(mergeReportLines(dry, true)[0]).toBe(`${repo}: 2 waiting, would merge 1; 1 stay as they are.`);
    const r = await mergeWaiting(db, repo, w, fakeEmbed);
    expect(r.merged).toHaveLength(1);
    expect((await listLessons(db, { repo, status: "proposed" })).map((l) => l.id)).toEqual([older]);
    expect((await getLesson(db, newer))!.status).toBe("retired");
    expect((await db.execute({ sql: "SELECT count(*) n FROM evidence WHERE lesson_id=?", args: [older] })).rows[0]!.n).toBe(2);
    expect((await getLesson(db, kept))!.status).toBe("live");
  });
  it("an addition to a kept lesson becomes an edit, and the suggestion leaves the list", async () => {
    const db = await openDb();
    const kept = await lesson(RUN, "live");
    const w8 = await lesson("Run pnpm lint before every push to main, and fix what it reports.", "proposed");
    const { w } = writer((_m, near) => ({ text: `${RUN} Fix what it reports.`, scope: "repo", decision: "update", target: near[0]!.id }));
    const r = await mergeWaiting(db, repo, w, fakeEmbed);
    expect(r.merged.map((m) => [m.id, m.into, m.how])).toEqual([[w8, kept, "edit"]]);
    expect(await listLessons(db, { repo, status: "proposed" })).toEqual([]);
    expect((await waitingEdits(db, repo)).map((e) => e.text)).toEqual([`${RUN} Fix what it reports.`]);
    await decide(db, kept, { status: "retired" });
    expect(await waitingEdits(db, repo)).toEqual([]);
  });
});
