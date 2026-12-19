import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { openDb } from "../src/store/db.js";
import { createLesson, decide, proposeEdit } from "../src/store/lessons.js";
import { routes } from "../src/ui/server.js";
import { useHome } from "./helpers.js";

let db: Awaited<ReturnType<typeof openDb>>;
const repo = "example.org/shop";
const q = new URLSearchParams({ repo, batch: "1" });
const get = (path: string) => routes["GET /api/" + path]!(db, q, {});
const wrong = (body: unknown, id = "s3") =>
  routes["POST /api/sessions/:id/wrong"]!(db, new URLSearchParams({ id, repo: "other" }), body);
const lesson = { repo_id: repo, source: "manual", by: "person", status: "live", text: "Check the total." };

beforeEach(async () => {
  vi.stubEnv("MUNINN_LOG_ROOT", useHome());
  db = await openDb();
  await db.execute({ sql: "INSERT INTO repos VALUES (?, '[]', 0)", args: [repo] });
  const sessions = ["main", "local-agent-mode-muninn", "reviewer", "builder"].map((role, i) => ({
    id: "s" + i, role, tool: "codex", branch: "refunds", task: "SECRET agent brief", label: "SECRET",
    started_at: "2026-12-15T10:00:00Z", ended_at: `2026-12-15T10:0${i}:00Z`,
  }));
  const run = { id: "run", repo_id: repo, sessions };
  await db.execute({ sql: "INSERT INTO runs VALUES ('run', ?, ?, ?, 1, ?)",
    args: [repo, sessions[0]!.started_at, sessions[3]!.ended_at, JSON.stringify(run)] });
});
afterEach(() => { db.close(); vi.unstubAllEnvs(); });

it("projects only Home fields, summarises the last three sessions and counts distinct lessons sent", async () => {
  await db.execute({ sql: "INSERT INTO handoffs VALUES ('h',?,'refunds','s3','codex',?,'now')",
    args: [repo, "Goal: Fix refunds\nDone: Fixed the limit.\nNext: Ship."] });
  await db.execute({ sql: "INSERT INTO plan_notes(repo_id,branch,who,state,text,at) VALUES (?,'refunds','Reviewer','done','Checked the fix.','2026-12-15T10:01:00Z')", args: [repo] });
  for (const [i, id] of ["a", "a", "b", "c"].entries())
    await db.execute({ sql: "INSERT INTO deliveries(id,ts,tool,session,event,lesson_id,outcome) VALUES (?,'now','codex','s3','start',?,?)",
      args: [String(i), id, i === 3 ? "limit" : "sent"] });
  const recent = await get("recent");
  expect(JSON.stringify(recent)).not.toMatch(/SECRET|task|local-agent-mode/);
  expect(recent).toMatchObject([
    { id: "s3", role: "builder", tool: "codex", repo, summary: "Fixed the limit.", told: 2 },
    { id: "s2", summary: "Checked the fix.", told: 0 },
    { id: "s1", role: "session", summary: "no summary yet" },
  ]);
});

it("counts an agent lesson as kept only after a check", async () => {
  await createLesson(db, lesson);
  const id = await createLesson(db, { ...lesson, agent: { who: "builder", when: "searched" } });
  expect(await get("impact")).toMatchObject({ unchecked: 1, counts: { too_early: 1 } });
  await decide(db, id, { status: "live" });
  expect(await get("impact")).toMatchObject({ unchecked: 0, counts: { too_early: 2 } });
});

it("puts the latest correction before edits and frequent suggestions even in a full batch", async () => {
  for (let i = 0; i < 5; i++) {
    const id = await createLesson(db, { ...lesson, text: "Lesson " + i });
    await proposeEdit(db, id, { text: "Revised " + i, quotes: [], by: "agent" });
  }
  await createLesson(db, { ...lesson, status: "proposed", sessions: 30 });
  await wrong({ text: "Check first." });
  const text = "Test <zero> before shipping.";
  const { recordId, lessonId } = await wrong({ text, step: "step 4" }) as Record<string,string>;
  expect((await db.execute({ sql: "SELECT * FROM records WHERE id=?", args: [recordId!] })).rows[0])
    .toMatchObject({ repo_id: repo, branch: "refunds", who: "engineer", session: "s3", tool: "codex", kind: "correction", text, quote: "step 4" });
  const queue = await get("lessons") as unknown[];
  expect(queue).toHaveLength(5);
  expect(queue[0]).toMatchObject({ id: lessonId, text, status: "proposed", youSaidThis: true,
    evidence: [{ session: "s3", tool: "codex", quote: text }] });
  expect(queue[1]).toMatchObject({ text: "Check first." });
  expect(queue[2]).toHaveProperty("edit");
});

it("rejects invalid requests without writing either half", async () => {
  for (const body of [null, {}, { text: 3 }, { text: " " }, { text: "ok", step: {} }])
    await expect(wrong(body)).rejects.toThrow();
  await expect(wrong({ text: "Check it." }, "missing")).rejects.toThrow("session");
  await db.execute("CREATE TRIGGER fail BEFORE INSERT ON evidence BEGIN SELECT RAISE(ABORT,'failed evidence'); END");
  await expect(wrong({ text: "Check it." })).rejects.toThrow("failed evidence");
  for (const table of ["records", "lessons"]) expect((await db.execute("SELECT * FROM " + table)).rows).toHaveLength(0);
});
