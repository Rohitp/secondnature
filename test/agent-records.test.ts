import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cursorRules } from "../src/deliver/cursor.js";
import { deliver } from "../src/deliver/hook.js";
import { END_NUDGE, endNudge, soundsLikeRuleOrCorrection } from "../src/deliver/record-nudge.js";
import { callTool } from "../src/mcp/server.js";
import { repoIdentity } from "../src/repo/identity.js";
import { reviewAdded, uncheckedLessons } from "../src/store/agent-lessons.js";
import { openDb } from "../src/store/db.js";
import { applyEdit, createLesson, ensureRepo, getLesson, listLessons, waitingEdits } from "../src/store/lessons.js";
import { review } from "../src/ui/review.js";
import { routes } from "../src/ui/routes-records.js";
import { fakeEmbed, tmp, useHome } from "./helpers.js";

let db: Awaited<ReturnType<typeof openDb>>;
const repo = "example.org/shop";
const embed = async () => fakeEmbed;
const rule = { repo, text: "Run browser checks inside the container.", quote: "Browser checks in the container are required.",
  why: "The host has different fonts.", who: "builder", when: "keyword", keywords: ["browser"], scope: "repo" };
const add = (fields = {}, name = "add_lesson") => callTool(db, name, { ...rule, ...fields }, embed);
const added = () => uncheckedLessons(db, repo);
const edit = "Run browser checks inside the container before merging.";
const saved = { session: process.env.CLAUDE_CODE_SESSION_ID, thread: process.env.CODEX_THREAD_ID, logs: process.env.MUNINN_LOG_ROOT };
/** The calling session's own log, holding what the engineer typed. */
function transcript(...typed: string[]) {
  const dir = join(process.env.MUNINN_LOG_ROOT!, "claude", "projects", "-shop");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "s1.jsonl"), typed.map((t) => JSON.stringify({ type: "user", cwd: "/shop", timestamp: "2026-12-19T10:00:00Z", message: { role: "user", content: t } })).join("\n") + "\n");
}
beforeEach(async () => {
  useHome();
  process.env.MUNINN_LOG_ROOT = tmp();
  process.env.CLAUDE_CODE_SESSION_ID = "s1";
  delete process.env.CODEX_THREAD_ID;
  transcript("Hi there", `Yes: ${rule.quote.toLowerCase()} Thanks.`);
  db = await openDb();
  await ensureRepo(db, repo, "/shop");
});
afterEach(() => {
  db.close();
  for (const [k, v] of [["CLAUDE_CODE_SESSION_ID", saved.session], ["CODEX_THREAD_ID", saved.thread], ["MUNINN_LOG_ROOT", saved.logs]] as const)
    if (v === undefined) delete process.env[k]; else process.env[k] = v;
});

describe("agent lessons", () => {
  it.each([
    [{ quote: "" }, "quote"],
    [{ scope: "everywhere" }, "every repo"],
    [{ when: "every_session" }, "every session"],
  ])("waits for %j regardless of a claimed status", async (fields, reason) => {
    expect(await add({ ...fields, checked_at: "now", status: "live" })).toContain(reason);
    expect(await listLessons(db)).toMatchObject([{ status: "proposed", added_by: "agent", checked_at: null, always_on: 0 }]);
    expect((await db.execute("SELECT * FROM triggers")).rows).toHaveLength(0);
  });
  it("waits when the quote isn't among what the engineer typed in the calling session", async () => {
    transcript("Something else entirely");
    expect(await add()).toContain("couldn't find the engineer's words");
    delete process.env.CLAUDE_CODE_SESSION_ID;
    expect(await add({ text: "Prefer snake case for database fields." })).toContain("couldn't find the engineer's words");
    expect(await added()).toHaveLength(0);
  });
  it("makes a quoted keyword rule live with evidence, and the alias uses the same tiers", async () => {
    expect(await add({}, "suggest_lesson")).toContain("engineer will check");
    expect(await added()).toMatchObject([{ added_by: "agent", checked_at: null, agent_name: rule.who, why: rule.why, always_on: 0 }]);
    expect((await db.execute("SELECT * FROM evidence")).rows[0]?.quote).toBe(rule.quote);
    expect((await db.execute("SELECT * FROM triggers")).rows[0]?.pattern).toBe("browser");
    expect(await callTool(db, "list_lessons", { repo }, embed)).toContain("added by an agent, not checked yet");
  });
  it("tells the agent on a matching prompt but writes no rules file until checked", async () => {
    const cwd = tmp();
    execFileSync("git", ["init", "-q", cwd]);
    execFileSync("git", ["-C", cwd, "remote", "add", "origin", "https://" + repo]);
    await add();
    const ask = (prompt: string) => deliver(db, "codex", { cwd, session_id: "topic", hook_event_name: "UserPromptSubmit", prompt });
    expect(await ask("Run the suite")).toBeNull();
    expect(await ask("Run the browser suite")).toContain("added by an agent, not checked yet");
    expect(JSON.stringify(await cursorRules(db, repo))).not.toContain(rule.text);
    await reviewAdded(db, (await added())[0]!.id, "check");
    expect(JSON.stringify(await cursorRules(db, repo))).toContain(rule.text);
  });
  it("protects a close lesson when the model is unavailable", async () => {
    await createLesson(db, { repo_id: repo, text: rule.text, status: "live", source: "manual", by: "person" });
    expect(await callTool(db, "add_lesson", { ...rule, text: edit }, async () => null)).toContain("Proposed an edit");
  });
  it("marks an approved proposal checked and preserves only-when-searched delivery", async () => {
    await add({ quote: undefined, when: "searched" });
    const [l] = await listLessons(db);
    await callTool(db, "review_lesson", { id: l!.id, action: "keep", engineer_said: "Keep that rule" }, embed);
    expect(await getLesson(db, l!.id)).toMatchObject({ status: "live", checked_at: expect.any(String), always_on: 0 });
    expect(await added()).toHaveLength(0);
    expect(await add({ text: edit })).toContain("Proposed an edit");
  });
  it("keeps searched lessons out of automatic delivery", async () => {
    await add({ when: "searched", role: "Reviewer" });
    expect(await added()).toMatchObject([{ role: "reviewer", always_on: 0 }]);
    expect((await db.execute("SELECT * FROM triggers")).rows).toHaveLength(0);
  });
  it("leaves a close waiting lesson alone", async () => {
    await add({ quote: undefined });
    expect(await add({ text: edit })).toContain("similar lesson is waiting");
    expect(await listLessons(db, { status: "proposed" })).toHaveLength(2);
  });
  it("proposes before and after for an engineer's lesson even without a stored vector", async () => {
    const id = await createLesson(db, { repo_id: repo, text: rule.text, source: "manual", status: "live", by: "person" });
    expect(await add({ text: edit })).toContain("Proposed an edit");
    const edits = await waitingEdits(db, repo);
    expect(edits).toMatchObject([{ lesson_id: id, before: rule.text, text: edit }]);
    expect(await listLessons(db)).toHaveLength(1);
    await applyEdit(db, edits[0]!.id);
    expect((await getLesson(db, id))?.text).toBe(edit);
  });
  it("logs immediate amendments until checked, then waits", async () => {
    await add();
    const id = (await added())[0]!.id;
    await add({ text: edit });
    expect(await added()).toMatchObject([{ id, text: edit, edited_by_person: 0, checked_at: null }]);
    expect((await db.execute("SELECT * FROM lesson_edits")).rows).toMatchObject([{ status: "applied", text: edit }]);
    await reviewAdded(db, id, "check");
    expect((await getLesson(db, id))?.checked_at).toBeTruthy();
    expect(await add()).toContain("Proposed an edit");
    expect((await getLesson(db, id))?.text).toBe(edit);
  });
  it("counts three in a rolling day even after checking", async () => {
    await add();
    const id = (await added())[0]!.id;
    await reviewAdded(db, id, "check");
    await add({ text: "Prefer snake case for database fields." });
    await add({ text: "Deploy releases on Tuesdays." });
    expect(await add({ text: "Update documentation alongside API changes." })).toContain("24 hours");
    await db.execute({ sql: "UPDATE lessons SET created_at='2020-01-01' WHERE id=?", args: [id] });
    expect(await add({ text: "Save screenshots under artifacts." })).toContain("engineer will check");
  });
  it.each(["rejected", "retired"])("blocks look-alikes of %s lessons", async status => {
    await createLesson(db, { repo_id: repo, text: rule.text, status, source: "manual", by: "person" });
    expect(await add({ text: "Inside the container run browser checks." })).toContain("rejected or removed");
    expect(await added()).toHaveLength(0);
  });
  it("restores the unchecked lesson, quote and keywords when a removal is undone", async () => {
    await add();
    const q = new URLSearchParams({ repo });
    const list = () => routes["GET /api/lessons/added"]!(db, q, {});
    const before = await list();
    expect(before).toMatchObject([{ added: { quote: rule.quote, tool: expect.any(String), created_at: expect.any(String) },
      triggers: ["browser"], agent_name: "builder", checked_at: null }]);
    q.set("id", (await added())[0]!.id);
    const result = await routes["POST /api/lessons/:id/remove"]!(db, q, {}) as { undo: string };
    expect(await list()).toEqual([]);
    await review(db, { action: "undo", id: result.undo });
    expect(await list()).toEqual(before);
  });

  it.each(["check", "remove", "edit"])("supports the HTTP %s action", async action => {
    await add();
    const q = new URLSearchParams({ repo });
    const [l] = await routes["GET /api/lessons/added"]!(db, q, {}) as { id: string }[];
    q.set("id", l!.id);
    await routes[`POST /api/lessons/:id/${action}`]!(db, q, { text: edit });
    expect(await added()).toHaveLength(0);
    const result = await getLesson(db, l!.id);
    if (action === "remove") {
      expect(result?.status).toBe("retired");
      expect(await add()).toContain("rejected or removed");
    } else expect(result?.checked_at).toBeTruthy();
    if (action === "edit") expect((await db.execute("SELECT * FROM lesson_edits")).rows).toMatchObject([{ status: "applied", by: "person", text: edit }]);
  });
});

describe("records and prompts", () => {
  it("tells a reviewer recent branch and repo decisions, and keeps questions and older items in the plan", async () => {
    const cwd = tmp();
    execFileSync("git", ["init", "-q", "-b", "topic", cwd]);
    const repo = repoIdentity(cwd)!;
    await ensureRepo(db, repo, cwd);
    const save = (text: string, fields = {}) => callTool(db, "record_decision", { repo, branch: "topic", text, kind: "decision", why: "Avoid regressions", who: "builder", ...fields }, embed);
    await save("Old answer", { kind: "answer" });
    await save("Earlier correction", { kind: "correction" });
    await db.execute("UPDATE records SET created_at=strftime('%Y-%m-%dT%H:%M:%fZ','now','-4 days')");
    await save("Builder only", { roles: ["builder"] });
    await save("Another branch", { branch: "other" });
    await save("All branches", { branch: "other", scope: "repo", kind: "incident" });
    await save("Open question", { kind: "question" });
    await save(rule.quote, { roles: ["Reviewer"] });
    const start = await deliver(db, "claude-code", { cwd, hook_event_name: "SessionStart", source: "startup", agent_type: "reviewer" });
    expect(start).toContain(rule.quote);
    expect(start).toContain("UTC · the builder agent");
    expect(start).toContain("All branches");
    expect(start!.indexOf(rule.quote)).toBeLessThan(start!.indexOf("All branches"));
    expect(start).not.toMatch(/Old answer|Earlier correction|Builder only|Another branch|Open question/);
    const sub = await deliver(db, "claude-code", { cwd, session_id: "sub", hook_event_name: "SubagentStart", agent_type: "builder" });
    expect(sub).toContain("Builder only");
    expect(sub).not.toContain(rule.quote);
    const plan = await callTool(db, "get_plan", { repo, branch: "topic" }, embed);
    expect(plan).toContain("Decisions on this branch");
    expect(plan).toContain("Earlier correction");
    expect(plan).toContain("Open question");
    expect(plan).not.toContain("Another branch");
    await db.execute("UPDATE records SET created_at='2020-01-01' WHERE kind='answer'");
    const q = new URLSearchParams({ repo, branch: "topic" });
    expect(await routes["GET /api/records"]!(db, q, {})).toHaveLength(5);
  });
  it("skips a session another agent launched even when the prompt looks like a rule", async () => {
    const cwd = tmp();
    execFileSync("git", ["init", "-q", cwd]);
    const data = JSON.stringify({ sessions: [{ id: "child", launched_by: "parent", typed: 1 }] });
    await db.execute({ sql: "INSERT INTO runs VALUES ('run',?,'2026','2026',1,?)", args: [repoIdentity(cwd), data] });
    expect(await deliver(db, "codex", { cwd, session_id: "child", hook_event_name: "UserPromptSubmit", prompt: "Testing is required." })).toBeNull();
  });
  it("still accepts the old tool name record, from agents whose session started before the rename", async () => {
    const cwd = tmp();
    execFileSync("git", ["init", "-q", "-b", "topic", cwd]);
    const repo = repoIdentity(cwd)!;
    await ensureRepo(db, repo, cwd);
    expect(await callTool(db, "record", { repo, branch: "topic", kind: "decision", text: "Use Intl, not date-fns.", why: "No new dependency.", who: "builder" }, embed)).toBe("Recorded on topic.");
    expect((await db.execute("SELECT text FROM records")).rows.map((r) => r.text)).toEqual(["Use Intl, not date-fns."]);
  });
  it("hears rules and corrections in short typed messages, not in long pastes or plain questions", () => {
    for (const t of ["No, don't mock fs in tests, use a temp dir.", "From now on, never use default exports.", "Let's go with Intl instead.", "Actually, use pnpm.", "We decided on Postgres.", "Prefer named exports here."])
      expect(soundsLikeRuleOrCorrection(t), t).toBe(true);
    for (const t of ["How is it going?", "Add a sum() util with tests.", "okay", "always " + "x".repeat(1000)])
      expect(soundsLikeRuleOrCorrection(t), t).toBe(false);
  });
  it("tells a starting subagent when to record, since it never sees muninn's connect instructions", async () => {
    const cwd = tmp();
    execFileSync("git", ["init", "-q", "-b", "topic", cwd]);
    const told = await deliver(db, "codex", { cwd, session_id: "s", hook_event_name: "SubagentStart", agent_type: "reviewer" });
    expect(told).toContain("record_decision (one sentence: what and why)");
    expect(told).toContain("add_lesson with their exact words");
  });
  it("asks once, when an agent that changed files finishes without recording anything", async () => {
    const dir = tmp();
    const log = join(dir, "s.jsonl"), quiet = join(dir, "q.jsonl");
    writeFileSync(log, JSON.stringify({ type: "custom_tool_call", name: "apply_patch" }) + "\n");
    writeFileSync(quiet, JSON.stringify({ type: "message", text: "Just a question" }) + "\n");
    // Only answered questions: nothing to ask about.
    expect(await endNudge(db, { session_id: "q", transcript_path: quiet })).toBeNull();
    expect(await endNudge(db, { session_id: "e", transcript_path: log })).toBe(END_NUDGE);
    expect(await endNudge(db, { session_id: "e", transcript_path: log })).toBeNull();
    // A subagent of the same session gets its own once.
    expect(await endNudge(db, { session_id: "e", agent_id: "sub1", agent_transcript_path: log })).toBe(END_NUDGE);
    expect(await endNudge(db, { session_id: "e", agent_id: "sub1", agent_transcript_path: log })).toBeNull();
    // Something was recorded in the session: no question.
    await db.execute({ sql: "INSERT INTO agent_queries (id,ts,repo,branch,session,tool,surface,query,results,ms) VALUES ('x',?,?,'main','r','codex','record_decision','Chose Intl',1,1)", args: [new Date().toISOString(), repo] });
    expect(await endNudge(db, { session_id: "r", transcript_path: log })).toBeNull();
    // Codex edits through shell commands too: uncommitted changes in the repo count.
    const cwd = tmp();
    execFileSync("git", ["init", "-q", cwd]);
    expect(await endNudge(db, { session_id: "g", cwd, transcript_path: quiet })).toBeNull();
    writeFileSync(join(cwd, "new.js"), "export const a = 1;\n");
    expect(await endNudge(db, { session_id: "g2", cwd, transcript_path: quiet })).toBe(END_NUDGE);
  });
  it("nudges on typed corrections at most once per five prompts per session", async () => {
    const prompt = (prompt: string, session_id = "one") => deliver(db, "codex", { hook_event_name: "UserPromptSubmit", prompt, session_id });
    expect(await prompt("Another Claude session sent a message: always check")).toBeNull();
    expect(await prompt("How is it going?")).toBeNull();
    expect(await prompt("always " + "x".repeat(1000))).toBeNull();
    expect(await prompt("Don’t use the host.")).toContain("add_lesson");
    for (const text of ["Never use the host", "okay", "stop doing that", "you should check"]) expect(await prompt(text)).toBeNull();
    expect(await prompt("That's wrong.")).toContain("add_lesson");
    expect(await prompt("Testing is required.", "two")).toContain("add_lesson");
  });
});
