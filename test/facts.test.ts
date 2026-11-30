import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { askData } from "../src/commands/ask.js";
import { callTool } from "../src/mcp/server.js";
import { openDb } from "../src/store/db.js";
import { addEvidence, createLesson, ensureRepo, getLesson, listLessons } from "../src/store/lessons.js";
import { fakeEmbed, useHome } from "./helpers.js";

const MIGRATION = readFileSync(join(__dirname, "../src/store/migrations/030_facts.sql"), "utf8");
const q = { tool: "claude-code", session: "s1", ts: "2026-11-01T10:00:00.000Z", quote: "the scorer lives in bench/score.py" };

beforeEach(useHome);
describe("facts", () => {
  it("the migration moves waiting notes to facts and leaves everything else, evidence included", async () => {
    const db = await openDb(); await ensureRepo(db, "shop", "/x");
    // As the old schema allowed: notes waiting for review next to a waiting rule, a kept note and a turned-down note.
    const waitingNote = await createLesson(db, { repo_id: "shop", text: "The benchmark scorer lives in bench/score.py.", source: "inferred", signal: "noticed", kind: "note", status: "proposed", by: "t" });
    const waitingRule = await createLesson(db, { repo_id: "shop", text: "Run the linter before pushing.", source: "inferred", signal: "stated", status: "proposed", by: "t" });
    const keptNote = await createLesson(db, { repo_id: "shop", text: "Deploys go through deploy.sh.", source: "inferred", signal: "explained", kind: "note", status: "live", by: "t" });
    const noNote = await createLesson(db, { repo_id: "shop", text: "Something turned down.", source: "inferred", signal: "noticed", kind: "note", status: "rejected", by: "t" });
    await addEvidence(db, waitingNote, [q]);
    await db.executeMultiple(MIGRATION);
    expect((await getLesson(db, waitingNote))!.status).toBe("fact");
    expect((await getLesson(db, waitingRule))!.status).toBe("proposed");
    expect((await getLesson(db, keptNote))!.status).toBe("live");
    expect((await getLesson(db, noNote))!.status).toBe("rejected");
    expect((await db.execute({ sql: "SELECT count(*) n FROM evidence WHERE lesson_id=?", args: [waitingNote] })).rows[0]!.n).toBe(1);
    expect((await listLessons(db, { repo: "shop", status: "proposed" })).map((l) => l.id)).toEqual([waitingRule]);
  });

  it("are found by search and Ask, and never listed as waiting", async () => {
    const db = await openDb(); await ensureRepo(db, "shop", "/x");
    const id = await createLesson(db, { repo_id: "shop", text: "The benchmark scorer lives in bench/score.py and compares against gold JSON.", source: "inferred", signal: "noticed", kind: "note", status: "fact", vector: (await fakeEmbed(["benchmark scorer"])).get("benchmark scorer"), by: "t" });
    const hits = await askData(db, "where is the benchmark scorer", "shop", { embed: fakeEmbed });
    expect(hits.map((h) => [h.id, h.status])).toEqual([[id, "fact"]]);
    expect(await callTool(db, "search_history", { query: "benchmark scorer", repo: "shop" }, async () => fakeEmbed)).toContain("bench/score.py");
    expect(await callTool(db, "list_lessons", { repo: "shop", waiting: true }, async () => fakeEmbed)).toBe("No suggestions are waiting.");
    expect(await callTool(db, "list_repos", {}, async () => fakeEmbed)).toContain("0 waiting");
  });
});
