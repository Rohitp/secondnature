import { describe, expect, it } from "vitest";
import { useHome } from "./helpers.js";
import { openDb } from "../src/store/db.js";
import { createLesson, decide, getEdit, getLesson, proposeEdit, listLessons } from "../src/store/lessons.js";
import { review } from "../src/ui/review.js";

async function fixture() {
  useHome();
  const db = await openDb();
  const id = await createLesson(db, {
    repo_id: null,
    source: "inferred",
    text: "Explain settings.",
    status: "live",
    by: "test",
  });
  const edit = await proposeEdit(db, id, {
    text: "Explain settings and give their location.",
    quotes: [{ session: "cx", tool: "codex", ts: new Date().toISOString(), quote: "Where is that?" }],
    by: "test",
  });
  const choice = {
    id,
    edit,
    at: (await getEdit(db, edit))!.updated_at,
    before: "Explain settings.",
    text: "Explain settings and give their location.",
    route: "always",
    global: true,
  };
  return { db, id, edit, choice };
}
describe("Review choices", () => {
  for (const action of ["keep", "drop", "separate"] as const)
    it("undoes " + action + " including the original edit and evidence", async () => {
      const { db, id, edit, choice } = await fixture();
      const result = await review(db, { ...choice, action });
      expect((await getLesson(db, id))!.text).toBe(action === "keep" ? choice.text : choice.before);
      expect((await getEdit(db, edit))!.status).toBe(action === "keep" ? "applied" : "dismissed");
      expect(await listLessons(db, { status: "live" })).toHaveLength(action === "separate" ? 2 : 1);
      expect((await db.execute("SELECT * FROM evidence")).rows).toHaveLength(action === "drop" ? 0 : 1);
      await review(db, { action: "undo", id: result.undo! });
      expect((await getLesson(db, id))!.text).toBe(choice.before);
      expect((await getEdit(db, edit))!.status).toBe("waiting");
      expect(await listLessons(db, { status: "live" })).toHaveLength(1);
      expect((await db.execute("SELECT * FROM evidence")).rows).toHaveLength(0);
      db.close();
    });
  it("does not overwrite later edits on undo", async () => {
    const { db, id, choice } = await fixture();
    const result = await review(db, { ...choice, action: "keep" });
    await decide(db, id, { text: "Another tab saved this." });
    await expect(review(db, { id: result.undo!, action: "undo" })).rejects.toThrow(/changed/);
    expect((await getLesson(db, id))!.text).toBe("Another tab saved this.");
    db.close();
  });
  it("preserves the older lesson's triggers when folding and restores the suggestion", async () => {
    const { db, id } = await fixture();
    const newer = await createLesson(db, {
      repo_id: null,
      source: "inferred",
      text: "Name the page.",
      status: "proposed",
      by: "test",
    });
    await decide(db, newer, { triggers: ["page"] });
    const result = await review(db, {
      action: "keep",
      id: newer,
      into: id,
      at: (await getLesson(db, newer))!.updated_at,
      before: "Explain settings.",
      text: "Explain settings and name the page.",
    });
    expect((await db.execute({ sql: "SELECT * FROM triggers WHERE lesson_id=?", args: [id] })).rows).toHaveLength(0);
    expect((await getLesson(db, newer))!.status).toBe("retired");
    await review(db, { id: result.undo!, action: "undo" });
    expect((await getLesson(db, newer))!.status).toBe("proposed");
    db.close();
  });
});

it("rolls back a separate lesson and leaves its edit waiting when the shared budget is full", async () => {
  const { db, choice, edit } = await fixture();
  const { saveSettings } = await import("../src/config.js");
  saveSettings({ sharedLessons: 3 });
  for (let i = 0; i < 3; i++) {
    const id = await createLesson(db, {
      repo_id: null,
      source: "manual",
      text: "Shared " + i,
      status: "live",
      by: "test",
    });
    await decide(db, id, { alwaysOn: true });
  }
  await expect(review(db, { ...choice, action: "separate" })).rejects.toThrow("Every session is full");
  expect((await getEdit(db, edit))!.status).toBe("waiting");
  expect(await listLessons(db, { status: "live" })).toHaveLength(4);
  db.close();
});
it("only writes a proposal if the file still matches the preview", async () => {
  const root = useHome(),
    db = await openDb();
  const { execFileSync } = await import("node:child_process");
  const { readFileSync, writeFileSync, mkdirSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { apply, propose, listProposals, preview, undo } = await import("../src/propose/index.js");
  execFileSync("git", ["init", "-q", root]);
  await db.execute({ sql: "INSERT INTO repos(id,paths) VALUES ('shop',?)", args: [JSON.stringify([root])] });
  await propose(db, {
    repo_id: "shop",
    kind: "guard",
    key: "push",
    title: "Ask first",
    why: "Stopped twice",
    payload: { rule: "Bash(git push:*)" },
    evidence: [],
  });
  const id = (await listProposals(db, "shop"))[0]!.id;
  const before = await preview(db, id);
  expect(before[0]!.before).toBeNull();
  mkdirSync(join(root, ".claude"));
  const file = join(root, ".claude", "settings.local.json");
  writeFileSync(file, "{}");
  await expect(apply(db, id, before)).rejects.toThrow("file changed");
  expect(readFileSync(file, "utf8")).toBe("{}");
  const current = await preview(db, id);
  await apply(db, id, current);
  expect(readFileSync(file, "utf8")).toBe(current[0]!.after);
  await undo(db, id);
  expect(readFileSync(file, "utf8")).toBe("{}");
  db.close();
});
