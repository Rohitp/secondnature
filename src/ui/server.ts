import { agentName } from "../actor.js";
import { correctSession, recentSessions } from "./sessions.js";
import { agentSource, routes as recordRoutes } from "./routes-records.js";
import type { Client } from "@libsql/client";
import { execFileSync, spawn } from "node:child_process";
import { userInfo } from "node:os";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { askData, originOf, shortRepo } from "../commands/ask.js";
import { askInThread, deleteThread, getThread, listThreads } from "../commands/answer.js";
import { logFile, withLinks } from "../commands/source-links.js";
import { homeData } from "../commands/home.js";
import { adoptRepo } from "../repo/adopt.js";
import { planBranches, planFileOn, setPlanFile } from "../plan/plan.js";
import { currentBranch } from "../handoff/handoff.js";
import { scanRunning, scanStalled, startAutoScan } from "../commands/auto.js";
import { getDial, recordFeedback, setDial } from "../store/dial.js";
import { loadEmbedder, modelCached, type Embed } from "../embed/model.js";
import { fillExplanations } from "../learn/explain.js";
import { replay } from "../learn/replay.js";
import { keepLine, openFlags, removeLine, restoreLine, rootOf } from "../memory/stale.js";
import { writerNotice as aiState, writerState, writerNames, clearAiOut, pickRunner, saveUsage } from "../learn/writer.js";
import { cachedReport, checkScan, insights, savedProof } from "./reports.js";
import { defaultRoute, isPreference, similar, suggestKeyword, usefulKeyword, worthSentence } from "../commands/review.js";
import { currentProvider, keyInfo, modelName, provider } from "../learn/keys.js";
import { anthropicModel } from "../learn/api.js";
import { changeKey, testKey } from "../commands/key.js";
import { home, saveSettings, settings } from "../config.js";
import { syncCursor } from "../deliver/cursor.js";
import { lessonFileMode, setLessonFile } from "../deliver/local-file.js";
import { review,checkBudget } from "./review.js";
import { apply, preview, dismiss, listProposals, proposeInstructions, undo } from "../propose/index.js";
import { repoIdentity } from "../repo/identity.js";
import { openDb } from "../store/db.js";
import { addToOlder, applyEdit, combine, decide, dismissEdit, ensureRepo, getLesson, keywordsInUse, listLessons, waitingEdits } from "../store/lessons.js";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// Read on every request, so an edited page shows on the next load without a restart.
const PAGE_PATH = join(dirname(fileURLToPath(import.meta.url)), "public", "index.html");
const page = () => readFileSync(PAGE_PATH, "utf8").replace("/* agentName */", () => agentName.toString());
// Changes whenever this process starts, so an open tab can tell the server restarted with new code.
const BOOT = randomBytes(6).toString("hex");
const pageHash = () => createHash("sha1").update(page()).digest("hex").slice(0, 12);

export type Handler = (db: Client, q: URLSearchParams, body: any) => Promise<unknown>;
/** Where the page's first-run setup is: connecting tools, downloading the model, reading sessions, done or failed. */
const firstRun: { stage: "idle" | "connecting" | "model" | "reading" | "done" | "error"; error: string | null } = { stage: "idle", error: null };
let embedder: Promise<Embed> | null = null;
const embed = () => (embedder ??= modelCached() ? loadEmbedder() : Promise.reject(new Error("The search model isn't downloaded yet. Run muninn learn once.")));

async function lessonDetail(db: Client, id: string) {
  const l = await getLesson(db, id);
  if (!l) return null;
  const evidence = (await db.execute({ sql: "SELECT tool,session,seen_at,quote FROM evidence WHERE lesson_id=? ORDER BY seen_at DESC LIMIT 20", args: [l.id] })).rows;
  const triggers = (await db.execute({ sql: "SELECT pattern FROM triggers WHERE lesson_id=?", args: [l.id] })).rows.map((r) => String(r.pattern));
  const sim = l.status === "proposed" ? await similar(db, l) : null;
  const fromWriter = l.suggested_keywords ? (JSON.parse(l.suggested_keywords) as string[]).filter(usefulKeyword) : [];
  const suggested = fromWriter.length ? fromWriter : [suggestKeyword(l.text)].filter(Boolean);
  const origin = await originOf(db, { id: l.id, source: l.source, signal: l.signal });
  // Files or folders the lesson names that are no longer in the repo: the lesson may be out of date.
  const missing = (await db.execute({ sql: "SELECT dst_id FROM links WHERE src_id=? AND rel='applies_to' AND how='missing'", args: [l.id] }).catch(() => ({ rows: [] }))).rows.map((r) => String(r.dst_id));
  const toldTools=(await db.execute({sql:"SELECT DISTINCT tool FROM deliveries WHERE lesson_id=? AND outcome='sent'",args:[id]})).rows.map(r=>r.tool);
  const keptAt=(await db.execute({sql:"SELECT min(changed_at) at FROM lesson_versions WHERE lesson_id=? AND json_extract(snapshot,'$.status')='live'",args:[id]})).rows[0]?.at;
  const pendingEdit = !!(await db.execute({sql:"SELECT 1 FROM lesson_edits WHERE lesson_id=? AND status='waiting'", args:[id]})).rows.length;
  return { ...l, youSaidThis: l.signal === "engineer_correction", toldTools, keptAt, pendingEdit, missing, worth: worthSentence(l as any, defaultRoute(l).route), preference: isPreference(l), defaults: defaultRoute(l), repo_short: shortRepo(l.repo_id), origin, evidence, triggers, suggested, similar: sim ? { id: sim.lesson.id, text: sim.lesson.text, plain: sim.lesson.plain, status: sim.lesson.status, score: sim.score, scope: sim.lesson.scope, repo_short: shortRepo(sim.lesson.repo_id), role: sim.lesson.role } : null };
}

/** Your first name for the sidebar: git's user.name, else your login on this Mac. */
function whoAmI(): string {
  try { const n = execFileSync("git", ["config", "--global", "user.name"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim(); if (n) return n.split(/\s+/)[0]!; } catch { /* no git name */ }
  try { return userInfo().username; } catch { return ""; }
}
/** A branch's plan for the page, defaulting to the branch checked out in the repo's folder, plus the other branches with plans. */
async function planView(db: Client, repo: string, branch: string | null, detail: boolean) {
  const row = (await db.execute({ sql: "SELECT paths FROM repos WHERE id=?", args: [repo] })).rows[0];
  const root = row ? ((JSON.parse(String(row.paths)) as string[]).find((p) => existsSync(p)) ?? null) : null;
  const checkedOut = root ? currentBranch(root) : null;
  const b = branch || checkedOut || "main";
  const { branchDetails } = await import("./branches.js");
  const view = { branch: b, checkedOut, ...await branchDetails(db, repo, b), fileOn: await planFileOn(db, repo) };
  // The read-only page doesn't need a Git merge check for every other branch.
  if (detail) return view;
  const branches = await planBranches(db, repo, root);
  if (!branches.some((x) => x.name === b)) branches.unshift({ name: b, open: 0, merged: false });
  const { getHistory } = await import("../plan/history.js");
  const { postedWorking } = await import("../plan/live.js");
  const working = await postedWorking(db, repo, b).catch(() => []);
  return { ...view, branches, history: await getHistory(db, repo, b), working };
}

export const routes: Record<string, Handler> = {
  ...recordRoutes,
  "GET /api/board": async (db, q) => (await import("./board.js")).board(db, q.get("repo") || null, Number(q.get("to"))),
  "GET /api/run": async (db, q) => (await import("./run.js")).runPage(db, q.get("id") || "", q.get("repo") || null),
  "POST /api/answers": async (db, _q, body) => (await import("../store/board.js")).answer(db, body),
  "GET /api/branches": async (db, q) => (await import("./branches.js")).branches(db, q.get("repo") || null),
  "GET /api/worktrees": async (db, q) => {
    const result = await (await import("./worktrees.js")).worktrees(db, q.get("repo") || null);
    const clashes = result.clashes;
    if (q.get("clashes") === "1") return { clashes };
    return { clashes, trees: result.trees.map(({ sha, committed, uncommitted, agent, ...tree }) => ({
      ...tree, committed: committed?.length ?? null, uncommitted: uncommitted?.length ?? null,
      agent: agent && { role: agent.role, tool: agent.tool },
    })) };
  },
  "POST /api/merge-order": async (db, _q, body) => (await import("./worktrees.js")).mergeOrder(db, String(body.repo || ""), String(body.id || "")),
  "GET /api/recent": (db, q) => recentSessions(db, q.get("repo") || null),
  "POST /api/sessions/:id/wrong": (db, q, body) => correctSession(db, q.get("id")!, body),
  "GET /api/lesson": async (db, q) => {
    const id = q.get("id") || "";
    const l = await lessonDetail(db, id);
    if (!l || l.id !== id) throw new Error("That lesson is gone.");
    const history = (
      await db.execute({
        sql: "SELECT text,why,decided_at,by FROM lesson_edits WHERE lesson_id=? AND status='applied' ORDER BY decided_at DESC",
        args: [id],
      })
    ).rows;
    const sessions = (
      await db.execute({
        sql: `SELECT d.tool,d.session,min(d.ts) at,
      max(EXISTS(SELECT 1 FROM evidence e WHERE e.lesson_id=d.lesson_id AND e.session=d.session AND e.seen_at>=d.ts AND e.seen_at>=?)) returned
      FROM deliveries d WHERE d.lesson_id=? AND d.outcome='sent' AND d.session IS NOT NULL GROUP BY d.tool,d.session ORDER BY at`,
        args: [l.reviewed_at || l.updated_at, id],
      })
    ).rows;
    const direct = (
      await db.execute({
        sql: `SELECT json_extract(snapshot,'$.text') text,changed_at decided_at,
      lag(json_extract(snapshot,'$.text')) OVER (ORDER BY changed_at,rowid) previous
      FROM lesson_versions WHERE lesson_id=? ORDER BY changed_at DESC`,
        args: [id],
      })
    ).rows;
    for (const item of direct)
      if (
        item.previous &&
        item.previous !== item.text &&
        !history.some(
          (h) =>
            h.text === item.text &&
            Math.abs(Date.parse(String(h.decided_at)) - Date.parse(String(item.decided_at))) < 1000,
        )
      )
        history.push(item);
    history.sort((a, b) => String(b.decided_at).localeCompare(String(a.decided_at)));
    return {
      ...l,
      added: l.added_by === "agent" ? await agentSource(db, id) : undefined,
      history,
      sessionsTold: sessions.map((s) => ({
        ...s,
        returned: !["confused", "friction"].includes(l.signal || "") && !!s.returned,
      })),
    };
  },
  "POST /api/review": async (db, _q, b) => review(db, b),
  "GET /api/preview": async (db, q) => preview(db, q.get("id") || ""),
  "GET /api/repos": async (db) => (await db.execute("SELECT r.id, (SELECT count(*) FROM lessons l WHERE l.repo_id=r.id AND l.status='proposed') + (SELECT count(*) FROM lesson_edits e JOIN lessons l ON l.id=e.lesson_id WHERE l.repo_id=r.id AND l.status='live' AND e.status='waiting') waiting, (SELECT count(*) FROM lessons l WHERE l.repo_id=r.id AND l.status='live') live FROM repos r ORDER BY live+waiting DESC, r.id")).rows,
  "GET /api/lessons": async (db, q) => {
    const repo = q.get("repo") || null;
    const status = q.get("status") || "proposed";
    if (status === "live" && q.get("all") === "1") {
      const rows = await db.execute({
        sql: `SELECT id,repo_id,scope,text,why,source,signal,sessions,off,always_on,added_by,checked_at,
          coalesce((SELECT min(changed_at) FROM lesson_versions WHERE lesson_id=l.id AND json_extract(snapshot,'$.status')='live'), reviewed_at, updated_at) keptAt,
          EXISTS(SELECT 1 FROM lesson_edits WHERE lesson_id=l.id AND status='waiting') pendingEdit,
          EXISTS(SELECT 1 FROM triggers WHERE lesson_id=l.id) hasKeywords,
          (SELECT count(*) FROM evidence WHERE lesson_id=l.id) examples,
          (SELECT group_concat(DISTINCT tool) FROM evidence WHERE lesson_id=l.id) seen,
          (SELECT group_concat(DISTINCT tool) FROM deliveries WHERE lesson_id=l.id AND outcome='sent') told
          FROM lessons l WHERE status='live' AND (? IS NULL OR repo_id=? OR scope='global') ORDER BY sessions DESC,last_seen DESC`,
        args: [repo, repo],
      });
      return Promise.all(rows.rows.map(async ({ source, signal, seen, told, ...l }) => ({
        ...l, origin: l.why ? undefined : await originOf(db, { id: String(l.id), source: String(source), signal: String(signal) }),
        tools: [...new Set([seen, told].filter(Boolean).join(",").split(",").filter(Boolean))],
      })));
    }
    // Kept lessons for every repo are told here too, wherever they were learned, so they're listed here.
    const rows = await listLessons(db, { repo, status, withAllRepos: status === "live" });
    const corrections = rows.filter(l => status === "proposed" && l.signal === "engineer_correction");
    const others = rows.filter(l => status !== "proposed" || l.signal !== "engineer_correction");
    const batch = q.get("batch") === "1";
    const limit = batch ? 5 : q.get("all") === "1" ? Infinity : 200;
    if (batch)
      others.sort((a, b) => b.sessions - a.sessions || (Number(b.wasted_tokens) || 0) - (Number(a.wasted_tokens) || 0));
    const out = [];
    for (const l of corrections.slice(0, limit)) out.push(await lessonDetail(db, l.id));
    // Waiting for review also holds new wording for kept lessons: the lesson, with the edit as a before and after.
    if (status === "proposed")
      for (const e of await waitingEdits(db, repo)) {
        if (out.length >= limit) break;
        const l = await lessonDetail(db, e.lesson_id);
        if (l)
          out.push({
            ...l, youSaidThis: false,
            edit: { id: e.id, by: e.by, before: e.before, after: e.text, why: e.why, quotes: e.quotes, at: e.updated_at },
          });
      }
    for (const l of others.slice(0, limit - out.length)) out.push(await lessonDetail(db, l.id));
    return out;
  },
  "GET /api/keywords": async (db, q) => keywordsInUse(db, q.get("repo") || null),
  // A first wording for adding a suggestion to the older lesson it repeats. Nothing changes until the engineer saves it.
  "POST /api/fold-draft": async (db, _q, b) => {
    const l = await getLesson(db, String(b.id ?? "")); const older = await getLesson(db, String(b.into ?? ""));
    if (!l || !older) throw new Error("No lesson with that id.");
    const runner = pickRunner("background");
    if (!runner?.runAsync) return { text: older.text, drafted: false };
    const { buildFoldPrompt, parseFold } = await import("../learn/fold.js");
    try {
      const text = parseFold(await runner.runAsync(buildFoldPrompt(older.text, l.text)), older.text); await saveUsage(db, runner, "lesson merge draft");
      return text === null ? { text: older.text, drafted: false, different: true } : { text, drafted: text !== older.text };
    }
    catch { return { text: older.text, drafted: false }; }
  },
  "POST /api/decide": async (db, _q, b) => {
    let id = String(b.id ?? "");
    if (!(await getLesson(db, id))) throw new Error("No lesson with that id.");
    // New wording suggested for a kept lesson: take it, or keep the lesson's words.
    if (b.action === "apply_edit") id = await applyEdit(db, String(b.edit ?? ""));
    else if (b.action === "dismiss_edit") id = await dismissEdit(db, String(b.edit ?? ""));
    else if (b.action === "reject") await decide(db, id, { status: "rejected" });
    else if (b.action === "retire") await decide(db, id, { status: "retired" });
    else if (b.action === "keep" || b.action === "save") {
      const keywords = String(b.keywords ?? "").toLowerCase().split(",").map((k) => k.trim()).filter(Boolean);
      const route = String(b.route ?? "none");
      if(b.budget && route==="always") {
        const old=(await getLesson(db,id))!;
        if(!old.always_on)await checkBudget(db,old.scope==="global",old.repo_id,id);
      }
      await decide(db, id, {
        ...(b.action === "keep" ? { status: "live" as const } : {}),
        ...(typeof b.text === "string" && b.text.trim() ? { text: b.text.trim() } : {}),
        ...(typeof b.news === "boolean" ? { news: b.news } : {}),
        ...(typeof b.global === "boolean" ? { global: b.global } : {}),
        // Which role hears it: a role name, or "" for every agent.
        ...(typeof b.role === "string" ? { role: b.role } : {}),
        alwaysOn: route === "always",
        triggers: route === "keyword" ? keywords : [],
      });
      // "Applies to" another repo: the lesson was learned in one repo but is about another, so move it there.
      if (typeof b.repo === "string" && b.repo && !b.global) {
        await db.execute({ sql: "INSERT OR IGNORE INTO repos (id,paths) VALUES (?,'[]')", args: [b.repo] });
        await db.execute({ sql: "UPDATE lessons SET repo_id=? WHERE id=?", args: [b.repo, id] });
      }
    } else if (b.action === "combine") {
      await combine(db, id, String(b.other ?? ""), typeof b.text === "string" && b.text.trim() ? b.text.trim() : undefined);
      await decide(db, id, { status: "live", alwaysOn: b.route === "always", triggers: b.route === "keyword" ? String(b.keywords ?? "").toLowerCase().split(",").map((k: string) => k.trim()).filter(Boolean) : [] });
    } else if (b.action === "fold") {
      // Added to the older lesson it repeats: that lesson keeps where and when it's told, and is the one shown after.
      id = await addToOlder(db, id, String(b.into ?? ""), typeof b.text === "string" && b.text.trim() ? b.text.trim() : undefined);
    } else if (b.action === "on" || b.action === "off") {
      // The switch: off keeps the lesson but stops agents being told it.
      const lesson = (await getLesson(db,id))!;
      if (b.budget && b.action==="on" && lesson.always_on) await checkBudget(db,lesson.scope==="global",lesson.repo_id,id);
      await decide(db, id, { off: b.action === "off" });
    } else throw new Error("Unknown action.");
    await syncCursor(db);
    // New text needs a new plain line and questions. Written in the background, so the page doesn't wait.
    const fresh = await getLesson(db, id);
    const runner = pickRunner("background");
    if (fresh && !fresh.plain && runner && ["live", "proposed"].includes(fresh.status)) void embed().then((e) => fillExplanations(db, runner, e, { ids: [id], async: true })).then(() => saveUsage(db, runner, "plain lines")).catch(() => { /* filled on the next learn */ });
    return lessonDetail(db, id);
  },
  "GET /api/report": async (db, q) => (await savedProof(db, q.get("repo") || null)).report,
  "GET /api/home": async (db, q) => homeData(db, q.get("repo") || null),
  // The running plan: read it, change it, and the PLAN.md switch. Changes refresh PLAN.md (if on) and Cursor's rules.
  // "When would this have been told?": trigger words tried against past sessions in the repo.
  "POST /api/replay": async (_db, _q, b) => {
    const repo = String(b.repo ?? ""); if (!repo) throw new Error("This lesson isn't tied to a repo, so there are no sessions to try it on.");
    const route = b.route === "always" || b.route === "none" ? b.route : "keyword";
    return replay(repo, route, String(b.words ?? "").split(","));
  },
  // Lines in CLAUDE.md (and similar files) that may be out of date: remove, put back, or keep.
  "GET /api/memory": async (db, q) => (await openFlags(db, q.get("repo") || null)).map((r) => ({ id: r.id, repo_id: r.repo_id, file: r.file, line: r.line, text: r.text, reason: r.reason, detail: r.detail, status: r.status })),
  "POST /api/memory": async (db, _q, b) => {
    const id = String(b.id ?? ""); const row = (await openFlags(db, null)).find((r) => r.id === id);
    if (!row) throw new Error("That line isn't flagged any more.");
    if (b.action === "keep") { await keepLine(db, id); return { ok: true }; }
    const root = await rootOf(db, row.repo_id);
    if (!root) throw new Error("Couldn't find this repo's folder.");
    const ok = b.action === "remove" ? await removeLine(db, id, root) : b.action === "restore" ? await restoreLine(db, id, root) : (() => { throw new Error("Unknown action."); })();
    if (!ok) throw new Error(b.action === "remove" ? `The line changed in ${row.file} since muninn checked it, so it was left alone.` : "Couldn't put the line back.");
    return { ok: true };
  },
  "GET /api/plan": async (db, q) => {
    const repo = q.get("repo"); if (!repo) throw new Error("Pick a repo to see its plan.");
    return planView(db, repo, q.get("branch"), q.has("detail"));
  },
  // The plan is kept by agents (plan_note) and muninn's rewrite; the engineer reads it here but doesn't edit it.
  "POST /api/plan": async () => { throw new Error("Agents keep this plan. To change it, tell an agent."); },
  "POST /api/plan-file": async (db, _q, b) => {
    const repo = String(b.repo ?? ""); if (!repo) throw new Error("Pick a repo first.");
    await setPlanFile(db, repo, !!b.on);
    return { fileOn: await planFileOn(db, repo) };
  },
  "GET /api/insights": async (_db, q) => insights(q.get("repo") || null, Number(q.get("days")) || 7),
  "GET /api/recall": async (db, q) => (await import("../commands/recall.js")).recallData(db, q.get("q") ?? "", q.get("repo") || null, { embed: await embed().catch(() => undefined), limit: 8 }),
  "POST /api/link": async (db, _q, b) => {
    const { setLink } = await import("../links/links.js");
    await setLink(db, ["decision", String(b.decision ?? "")], "motivates", ["outcome", String(b.outcome ?? "")], b.action === "add");
    return { ok: true };
  },
  "GET /api/proposals": async (db, q) => {
    const repo = q.get("repo") || null;
    const since = new Date(Date.now() - 14 * 86_400_000).toISOString();
    if(q.get("all")==="1")return listProposals(db,repo,"applied");
    return { waiting: await listProposals(db, repo, "proposed"), applied: (await listProposals(db, repo, "applied")).filter((p) => (p.decided_at ?? "") >= since).slice(0, 5) };
  },
  "POST /api/proposals": async (db, _q, b) => {
    const id = String(b.id ?? "");
    if (b.action === "apply") return apply(db, id,b.expected);
    if (b.action === "restore") { await db.execute({sql:"UPDATE proposals SET status='proposed', decided_at=NULL WHERE id=? AND status='dismissed'",args:[id]}); return {ok:true}; }
    if (b.action === "dismiss") { await dismiss(db, id); return { ok: true }; }
    if (b.action === "undo") { await undo(db, id); return { ok: true }; }
    throw new Error("Unknown action.");
  },
  "POST /api/propose": async (db, _q, b) => {
    const repo = String(b.repo ?? ""); if (!repo) throw new Error("Pick a repo first.");
    const runner = pickRunner("judge");
    if (!runner) throw new Error("This needs the claude (or codex) command, which muninn couldn't find.");
    const r = await proposeInstructions(db, repo, runner);
    await saveUsage(db, runner, "instruction review");
    return r;
  },
  "GET /api/lesson-file": async (db, q) => { const repo = q.get("repo"); if (!repo) throw new Error("Pick a repo first."); return { mode: await lessonFileMode(db, repo) }; },
  "POST /api/lesson-file": async (db, _q, b) => {
    const repo = String(b.repo ?? ""); if (!repo) throw new Error("Pick a repo first.");
    const r = await setLessonFile(db, repo, b.mode === "local" ? "local" : "off");
    return { mode: await lessonFileMode(db, repo), written: !!r };
  },
  "GET /api/queries": async (db, q) => {
    const { listQueries, lessonFinds } = await import("../store/queries.js");
    const days = Number(q.get("days") || 7);
    const queries = await listQueries(db, { repo: q.get("repo") || null, days });
    // The text of each lesson a question found, so an opened question shows it, whichever repo the lesson is kept in.
    const ids = [...new Set(queries.flatMap((x) => x.result_ids).filter((r) => r.kind === "lesson" || r.kind === "note").map((r) => r.id))].slice(0, 400);
    const lessonText: Record<string, string> = {};
    if (ids.length) for (const r of (await db.execute({ sql: `SELECT id, text FROM lessons WHERE id IN (${ids.map(() => "?").join(",")})`, args: ids })).rows) lessonText[String(r.id)] = String(r.text);
    return { queries, lessonText, lessonFinds: await lessonFinds(db, { days: Number(q.get("findsDays") || 3650) }) };
  },
  "GET /api/told": async (db, q) => (await import("../commands/told.js")).toldData(db, q.get("repo") || null, Number(q.get("days") || 7)),
  "GET /api/role-effects": async (db, q) => (await import("../workflow/effect.js")).roleEffects(db, q.get("repo") || null),
  "GET /api/runs": async (db, q) => (await import("../workflow/runs.js")).listRuns(db, { repo: q.get("repo") || null, teamOnly: q.get("all") !== "1", limit: Number(q.get("limit") || 30) }),
  "GET /api/rules": async (db, q) => { const repo = q.get("repo"); if (!repo) throw new Error("Pick a repo first."); return (await import("../deliver/auto-rules.js")).rulesState(db, repo); },
  "POST /api/rules": async (db, _q, b) => {
    const repo = String(b.repo ?? ""); if (!repo) throw new Error("Pick a repo first.");
    if (b.tool !== "cursor" && b.tool !== "antigravity") throw new Error("Rules are for cursor or antigravity.");
    const m = await import("../deliver/auto-rules.js");
    await m.setRules(db, repo, b.tool, !!b.on);
    return m.rulesState(db, repo);
  },
  "POST /api/dial": async (db, _q, b) => { await setDial(db, b.repo || null, b.dial); return { dial: await getDial(db, b.repo || null) }; },
  "POST /api/feedback": async (db, _q, b) => {
    if (b.verdict !== "helped" && b.verdict !== "wrong") throw new Error("Feedback is helped or wrong.");
    await recordFeedback(db, { lessonId: b.kind === "handoff" ? null : String(b.id), handoffId: b.kind === "handoff" ? String(b.id) : null, session: b.session ?? null, verdict: b.verdict });
    return { ok: true };
  },
  "GET /api/handoffs": async (db, q) => {
    const repo = q.get("repo");
    return (await db.execute({ sql: `SELECT id,repo_id,branch,session,tool,created_at,text FROM handoffs ${repo ? "WHERE repo_id=?" : ""} ORDER BY created_at DESC LIMIT 30`, args: repo ? [repo] : [] })).rows;
  },
  "GET /api/ask": async (db, q) => askData(db, q.get("q") ?? "", q.get("repo") || null, { includeWaiting: true, embed: await embed().catch(() => undefined) }),
  "POST /api/answer": async (db, _q, b) => {
    const runner = pickRunner("background");
    if (!runner) throw new Error("Choose an LLM in Settings in muninn ui.");
    try { const r = await askInThread(db, String(b.q ?? ""), b.repo || null, runner, await embed(), b.thread ? String(b.thread) : null); return { ...r.answer, sources: await withLinks(db, r.answer.sources), thread: r.thread }; }
    finally { await saveUsage(db, runner, "answer"); }
  },
  // Opens a past session's log in Finder (or the file manager), so a source can be checked at its origin.
  "POST /api/reveal": async (db, _q, b) => {
    const f = await logFile(db, String(b.session ?? ""));
    if (!f) throw new Error("That session's log isn't on this machine any more.");
    if (process.platform === "darwin") spawn("open", ["-R", f], { stdio: "ignore", detached: true }).unref();
    else if (process.platform === "linux") spawn("xdg-open", [dirname(f)], { stdio: "ignore", detached: true }).unref();
    else throw new Error(`The log is at ${f}`);
    return { file: f };
  },
  "GET /api/ask-suggestions": async (db, q) => (await import("../commands/suggestions.js")).getSuggestions(db, q.get("repo") || null),
  "GET /api/threads": async (db, q) => listThreads(db, q.get("repo") || null),
  "GET /api/thread": async (db, q) => {
    const t = await getThread(db, q.get("id") ?? ""); if (!t) throw new Error("That thread is gone.");
    return { ...t, turns: await Promise.all(t.turns.map(async (u) => ({ ...u, sources: await withLinks(db, u.sources) }))) };
  },
  "POST /api/thread-delete": async (db, _q, b) => { await deleteThread(db, String(b.id ?? "")); return { ok: true }; },
  // "Is it helping?": each kept lesson's outcome, output trims, and repeated problems by day for the chart.
  "GET /api/impact": async (db, q) => {
    const repo = q.get("repo") || null;
    const { headline, PROOF_MIN_SESSIONS } = await import("../learn/proof.js");
    const proof = await savedProof(db, repo);
    const DAYS = 14; const since = new Date(Date.now() - DAYS * 86_400_000).toISOString().slice(0, 10);
    const inRepo = repo ? "AND (l.repo_id=? OR l.scope='global')" : "";
    const args = repo ? [since, repo] : [since];
    const unchecked = Number((await db.execute({
      sql: `SELECT count(*) n FROM lessons l WHERE status='live' AND added_by='agent' AND checked_at IS NULL ${inRepo}`,
      args: repo ? [repo] : [],
    })).rows[0]!.n);
    // Sessions a problem turned up in, per day: problems a kept lesson covers, and the rest.
    const ev = (await db.execute({ sql: `SELECT substr(e.seen_at,1,10) day, l.status='live' AND (l.added_by IS NOT 'agent' OR l.checked_at IS NOT NULL) kept, count(DISTINCT e.session||e.lesson_id) n FROM evidence e JOIN lessons l ON l.id=e.lesson_id WHERE substr(e.seen_at,1,10)>=? ${inRepo} AND l.status IN ('live','proposed','retired') GROUP BY 1,2`, args })).rows;
    const keptOn = (await db.execute({ sql: `SELECT substr(coalesce(l.reviewed_at,l.created_at),1,10) day, count(*) n FROM lessons l WHERE l.status='live' AND (l.added_by IS NOT 'agent' OR l.checked_at IS NOT NULL) AND substr(coalesce(l.reviewed_at,l.created_at),1,10)>=? ${inRepo} GROUP BY 1`, args })).rows;
    const days = [...Array(DAYS)].map((_, i) => new Date(Date.now() - (DAYS - 1 - i) * 86_400_000).toISOString().slice(0, 10)).map((day) => ({
      day,
      covered: Number(ev.find((r) => r.day === day && Number(r.kept))?.n ?? 0),
      other: Number(ev.find((r) => r.day === day && !Number(r.kept))?.n ?? 0),
      kept: Number(keptOn.find((r) => r.day === day)?.n ?? 0),
    }));
    return { unchecked, headline: headline(proof), minSessions: PROOF_MIN_SESSIONS, counts: proof.counts, lessons: proof.lessons.map(({ id, text, keptAt, before, after, sent, sentSessions, sessionsSince, outcome, verdict, stale, fix }) => ({ id, text, keptAt, before, after, sent, sentSessions, sessionsSince, outcome, verdict, stale, fix })), fixes: proof.report.fixes, days };
  },
  // "Make a page to send someone": the same one-page report as muninn report --page, shown in Finder.
  "POST /api/proof-page": async (db, _q, b) => {
    const repo = typeof b.repo === "string" && b.repo ? b.repo : null;
    const { proofHtml } = await import("../learn/proof.js");
    const { home } = await import("../config.js");
    const { mkdirSync, writeFileSync } = await import("node:fs");
    const proof = await savedProof(db, repo);
    // In Downloads, where a page to send someone is easy to find; muninn's own folder if there's no Downloads.
    const { homedir } = await import("node:os"); const { existsSync } = await import("node:fs");
    const dl = join(homedir(), "Downloads");
    const file = join(existsSync(dl) ? dl : join(home(), "reports"), `secondnature-report-${repo ? `${repo.split("/").pop()}-` : ""}${proof.at.slice(0, 10)}.html`);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, proofHtml(proof));
    if (process.platform === "darwin") spawn("open", ["-R", file], { stdio: "ignore", detached: true }).unref();
    return { file };
  },
  // First run: what's on this Mac, then connect, download the model and read every repo, then the top finds.
  "GET /api/firstrun": async (db) => {
    const { logFiles, reposInLogs } = await import("../logs/discover.js");
    const { installed, codexPresent } = await import("../commands/install.js");
    const f = logFiles(); const repos = reposInLogs();
    const tools = [
      { id: "claude-code", name: "Claude Code", logs: f.claude.length, how: "Told by hooks: at session start, on your prompt, when a command fails" },
      { id: "cursor", name: "Cursor", logs: f.cursor.length, how: "Told by rules files in each repo where you use it, kept out of git" },
      { id: "antigravity", name: "Antigravity", logs: f.antigravity.length, how: "Told by rules and hooks, per agent role" },
      { id: "codex", name: "Codex", logs: f.codex.length, how: "Told by hooks", present: codexPresent() },
    ].filter((t) => t.logs > 0 || t.present || t.id === "claude-code");
    const n = (sql: string) => db.execute(sql).then((r) => Number(r.rows[0]?.n ?? 0));
    return {
      tools, repos: repos.size, hooked: installed("claude-code").length > 0, model: modelCached(), writer: !!pickRunner("judge"),
      stage: firstRun.stage, error: firstRun.error, scanning: scanRunning(),
      lastLearn: String((await db.execute("SELECT value FROM meta WHERE key='last_learn'")).rows[0]?.value ?? "") || null,
      found: await n("SELECT count(*) n FROM lessons WHERE status='proposed'"), kept: await n("SELECT count(*) n FROM lessons WHERE status='live'"),
      foundRepos: await n("SELECT count(DISTINCT repo_id) n FROM lessons WHERE status='proposed'"),
    };
  },
  "POST /api/firstrun": async () => {
    if (firstRun.stage === "connecting" || firstRun.stage === "model" || firstRun.stage === "reading") return { stage: firstRun.stage };
    Object.assign(firstRun, { stage: "connecting", error: null });
    // Runs on after the request returns; the page polls GET /api/firstrun for the stage.
    void (async () => {
      try {
        const { connectEverything } = await import("../commands/connect.js");
        await connectEverything();
        if (!modelCached()) { firstRun.stage = "model"; embedder = null; await loadEmbedder(); }
        firstRun.stage = "reading";
        startAutoScan({ force: true });
        // The scan runs in its own process: wait for its lock to clear (it can take a few minutes).
        await new Promise((r) => setTimeout(r, 3000));
        while (scanRunning()) await new Promise((r) => setTimeout(r, 3000));
        firstRun.stage = "done";
      } catch (e) { Object.assign(firstRun, { stage: "error", error: e instanceof Error ? e.message : String(e) }); }
    })();
    return { stage: firstRun.stage };
  },
  // Which coding tools are set up to be told, for Home's "Connected tools".
  "GET /api/tools": async (db, q) => {
    const { installed, codexPresent, codexStartupState } = await import("../commands/install.js");
    const repo = q.get("repo");
    const rules = repo ? await (await import("../deliver/auto-rules.js")).rulesState(db, repo).catch(() => null) : null;
    const out: { id: string; name: string; on: boolean; state: string; missing?: boolean; setup?: boolean; delivery?: unknown }[] = [];
    const cc = installed("claude-code").length > 0;
    out.push({ id: "claude-code", name: "Claude Code", on: cc, state: cc ? "Told by hooks" : "Not set up. Run muninn setup" });
    if (rules && repo) {
      const { rulesMissing } = await import("../deliver/auto-rules.js");
      for (const [id, name, how] of [["cursor", "Cursor", "Told by rules files"], ["antigravity", "Antigravity", "Told by rules and hooks"]] as const) {
        const missing = rules[id].on && (await rulesMissing(db, repo, id).catch(() => false));
        out.push({ id, name, on: rules[id].on && !missing, missing, state: missing ? "Rules file missing" : rules[id].on ? how : "Off in this repo" });
      }
    }
    if (!repo && q.get("summary")==="1") {
      const {rulesMissing} = await import("../deliver/auto-rules.js");
      for (const id of ["cursor","antigravity"] as const) {
        const client = id==="cursor" ? await import("../deliver/cursor.js") : await import("../deliver/antigravity.js");
        const enabled = await client.enabled(db);
        const missing = (await Promise.all(enabled.map(r=>rulesMissing(db,r,id).catch(()=>false)))).filter(Boolean).length;
        const n = enabled.length - missing;
        out.push({id,name:id==="cursor"?"Cursor":"Antigravity",on:n>0&&!missing,missing:!!missing,
          state:missing ? `Rules file missing in ${missing} ${missing===1?"repo":"repos"}` : n ? `Working in ${n} ${n===1?"repo":"repos"}` : "Not set up"});
      }
    }
    if (codexPresent()) {
      const startup = codexStartupState();
      const delivery = (await db.execute({
        sql: `SELECT d.ts, l.text FROM deliveries d JOIN lessons l ON l.id=d.lesson_id
              WHERE d.tool='codex' AND d.event='SessionStart' AND d.outcome='sent'
                AND (d.trigger_id IS NULL OR d.trigger_id != 'AGENTS.md')
              ORDER BY d.ts DESC LIMIT 1`,
      })).rows[0] ?? null;
      const setup = startup !== "configured";
      const state = startup === "repair" ? "Needs repair" : setup ? "Setup needed" : delivery ? "Startup lesson sent" : "Waiting for first startup lesson";
      out.push({ id: "codex", name: "Codex", on: !setup && !!delivery, state, setup, delivery });
    }
    return out;
  },
  "POST /api/codex-hooks": async () => {
    const { codexPresent, installFor } = await import("../commands/install.js");
    if (!codexPresent()) throw new Error("Open Codex on this Mac first.");
    return { changed: installFor("codex").length > 0 };
  },
  // Your name for the sidebar: git's user.name, else your login on this Mac.
  "GET /api/settings": async (db, q) => {
    const cfg = settings(); const repo = q.get("repo") || null;
    const apiProvider = currentProvider(), writerStates = writerState();
    const { ignoredRepos } = await import("../store/ignore.js");
    const since = new Date(Date.now() - 7 * 86_400_000).toISOString();
    const c = (await db.execute({ sql: "SELECT count(*) n, sum(cost_usd) cost, count(cost_usd) priced FROM llm_calls WHERE ts>=?", args: [since] })).rows[0]!;
    const exchanges = Number((await db.execute("SELECT count(*) n FROM chunks")).rows[0]?.n ?? 0);
    const { statSync, readdirSync } = await import("node:fs");
    let bytes = 0; try { for (const f of readdirSync(home())) { try { const st = statSync(join(home(), f)); if (st.isFile()) bytes += st.size; } catch { /* gone */ } } } catch { /* no home yet */ }
    const shared = repo ? (await (await import("../deliver/team.js")).sharedIn(db, repo)).targets.size > 0 : false;
    return {
      usage:(await db.execute({sql:"SELECT provider,count(*) calls,sum(cost_usd) cost,count(cost_usd) priced FROM llm_calls WHERE ts>=? GROUP BY provider",args:[new Date(new Date().getFullYear(),new Date().getMonth(),1).toISOString()]})).rows,
      lastTold: (await db.execute({sql: "SELECT tool,max(ts) at FROM deliveries WHERE outcome='sent' AND lesson_id IS NOT NULL AND (? IS NULL OR repo=?) GROUP BY tool", args:[repo,repo]})).rows,
      dial:await getDial(db,repo), repoLessons:cfg.repoLessons,sharedLessons:cfg.sharedLessons,
      who: whoAmI(), maxPerDelivery: cfg.maxPerDelivery, tokensPerSession: cfg.tokensPerSession, handOver: cfg.handOver !== false, warnFails: cfg.warnFails !== false,
      writer: process.env.MUNINN_WRITER || cfg.writer, found: Object.fromEntries(writerStates.filter(w => w.name !== "api").map(w => [w.name, w.state !== "not installed"])),
      writers: cfg.writers, writerStates, writerFromEnv: !!process.env.MUNINN_WRITER,
      apiProvider, apiModel: cfg.apiModel, key: keyInfo(apiProvider),
      defaults: { background: anthropicModel("background"), judge: anthropicModel("judge") },
      cost: { calls: Number(c.n ?? 0), usd: c.priced ? Number(c.cost ?? 0) : null, unpriced: Number(c.n ?? 0) - Number(c.priced ?? 0) },
      kept: { exchanges, bytes }, home: home(), ignored: [...(await ignoredRepos(db))], shared,
    };
  },
  "POST /api/settings": async (_db, _q, b) => {
    const change: Record<string, unknown> = {};
    if ([5,10,15].includes(b.repoLessons)) change.repoLessons=b.repoLessons;
    if ([3,5,8].includes(b.sharedLessons)) change.sharedLessons=b.sharedLessons;
    if (typeof b.handOver === "boolean") change.handOver = b.handOver;
    if (typeof b.warnFails === "boolean") change.warnFails = b.warnFails;
    if (b.writer === "" || b.writer === "claude" || b.writer === "codex") change.writer = b.writer;
    if ("writers" in b) {
      if (!Array.isArray(b.writers) || b.writers.some((n: any) => !writerNames.includes(n)) || new Set(b.writers).size !== b.writers.length)
        throw new Error("Choose each LLM at most once.");
      change.writers = b.writers;
      if (settings().writer !== "none") change.writer = "";
    }
    if ("apiProvider" in b) change.apiProvider = provider(b.apiProvider);
    const switched = change.apiProvider && change.apiProvider !== currentProvider();
    if (switched) change.apiModel = "";
    if ("apiModel" in b) change.apiModel = modelName(b.apiModel);
    saveSettings(change as never);
    if (switched) clearAiOut("api");
    return { ok: true };
  },
  // Share kept lessons with your team: .muninn/lessons.md and the same list in CLAUDE.md, AGENTS.md and the rules files.
  "POST /api/share": async (db, _q, b) => {
    const repo = String(b.repo ?? ""); if (!repo) throw new Error("Pick a repo first.");
    const t = await import("../deliver/team.js");
    if (!b.on) return { files: await t.unshare(db, repo), on: false };
    const r = await t.share(db, repo);
    return { files: r.files, lessons: r.lessons, on: true };
  },
  // Leave a repo alone (this deletes what secondnature kept for it), or read it again.
  "POST /api/ignore": async (db, _q, b) => {
    const repo = String(b.repo ?? ""); if (!repo) throw new Error("Which repo?");
    const ig = await import("../store/ignore.js");
    if (b.on) return { removed: await ig.ignoreRepo(db, repo) };
    await ig.unignoreRepo(db, repo); return { removed: 0 };
  },
  "GET /api/version": async () => ({ boot: BOOT, page: pageHash() }),
  // Scans: when the last one finished, whether one is running, and "Check now".
  "GET /api/scan": async (db) => ({ ai: aiState(), running: scanRunning(), stalled: scanStalled(), needsModel: !modelCached(), lastLearn: String((await db.execute("SELECT value FROM meta WHERE key='last_learn'")).rows[0]?.value ?? "") || null }),
  "POST /api/key": async (_db, _q, b) => {
    if (typeof b.key !== "string") throw new Error("Enter an API key.");
    changeKey(provider(b.provider), b.key);
    return { ok: true };
  },
  "POST /api/key-remove": async (_db, _q, b) => {
    const p = provider(b.provider);
    changeKey(p, null);
    return { ok: true, key: keyInfo(p) };
  },
  "POST /api/key-test": async () => testKey(),
  "POST /api/ai-retry": async () => { clearAiOut(); return { ok: true }; },
  "POST /api/scan": async () => ({ started: startAutoScan({ force: true }), running: true }),
  // What a run of autonomous work shows: kept findings for runs the page lists, or one call to your Claude for a run.
  "POST /api/run-findings": async (db, _q, b) => {
    const m = await import("../commands/run-findings.js");
    if (b.action === "find") {
      const run = b.run as import("../commands/run-findings.js").Run;
      if (!run?.id || !Array.isArray(run.sessions) || !Array.isArray(run.handoffs)) throw new Error("That run is missing its sessions.");
      const runner = pickRunner("judge"); if (!runner) throw new Error("Choose an LLM in Settings in muninn ui.");
      try { return await m.findRunFindings(db, run, runner); } finally { await saveUsage(db, runner, "run findings"); }
    }
    // The runs the page shows: their numbers, and findings kept from an earlier look.
    const runs = (Array.isArray(b.runs) ? b.runs : []).filter((r: { sessions?: unknown; handoffs?: unknown }) => Array.isArray(r?.sessions) && Array.isArray(r?.handoffs)) as import("../commands/run-findings.js").Run[];
    const saved = await m.savedFindings(db, runs);
    return Object.fromEntries(runs.map((r) => [r.id, { numbers: m.runNumbers(r), findings: saved[r.id] ?? null }]));
  },
  // The pull request's "why" for a branch: the one written before, or a new one from your Claude.
  "GET /api/pr-why": async (db, q) => { const repo = q.get("repo"), branch = q.get("branch"); if (!repo || !branch) throw new Error("Pick a repo and branch first."); return (await import("../commands/pr-why.js")).savedPrWhy(db, repo, branch); },
  "POST /api/pr-why": async (db, _q, b) => {
    const repo = String(b.repo ?? ""), branch = String(b.branch ?? ""); if (!repo || !branch) throw new Error("Pick a repo and branch first.");
    const runner = pickRunner("judge"); if (!runner) throw new Error("Choose an LLM in Settings in muninn ui.");
    try { return await (await import("../commands/pr-why.js")).writePrWhy(db, repo, branch, runner); } finally { await saveUsage(db, runner, "pull request why"); }
  },
  // The last few exchanges of the session that wrote a handoff, for "Show that session".
  "GET /api/session-tail": async (db, q) => (await import("../commands/pr-why.js")).sessionTail(db, q.get("session") ?? ""),
  "GET /api/schedule": async () => { const m = await import("../commands/schedule.js"); return { supported: m.scheduleSupported(), on: m.scheduleOn(), everyHours: m.EVERY_HOURS }; },
  "POST /api/schedule": async (_db, _q, b) => { const m = await import("../commands/schedule.js"); m.setSchedule(!!b.on); return { supported: true, on: m.scheduleOn(), everyHours: m.EVERY_HOURS }; },
};

for (const name of ["impact", "insights"]) {
  const route = "GET /api/" + name;
  routes[route] = cachedReport(name, routes[route]!);
}
// Also catch decisions made through Review, including undo and edits to agent lessons.
for (const [path, handle] of Object.entries(routes)) {
  if (!/^POST \/api\/(decide|review|lessons\/|sessions\/|ignore|proposals|lesson-file|share|memory)/.test(path)) continue;
  routes[path] = async (db, q, body) => {
    const result = await handle(db, q, body);
    void checkScan(db, true).catch(() => {});
    return result;
  };
}

export async function routeResponse(work: Promise<unknown>, method: string, ms = 15_000) {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      work.then(body => ({ code: 200, body })),
      new Promise<{ code: number; body: unknown }>(resolve => {
        timer = setTimeout(() => resolve({ code: 503, body: { error: method === "GET"
          ? "That took too long. Nothing was changed." : "That took too long. It may still finish. Check before trying again." } }), ms);
      }),
    ]);
  } finally { clearTimeout(timer); }
}

const readBody = (req: IncomingMessage) => new Promise<string>((ok, fail) => {
  let s = ""; req.setEncoding("utf8");
  req.on("data", (c) => { s += c; if (s.length > 1e6) { fail(new Error("Body too large")); req.destroy(); } });
  req.on("end", () => ok(s)); req.on("error", fail);
});
const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/**
 * A local page for reviewing and editing lessons. Listens on 127.0.0.1 only, and every request needs
 * a random token from the URL muninn prints, so other web pages in the browser can't call it.
 */
/** A free local port: the one asked for if it's free, else any. */
function freePort(want: number): Promise<number> {
  return new Promise((ok) => {
    const probe = createServer();
    probe.once("error", () => { const any = createServer(); any.listen(0, "127.0.0.1", () => { const a = any.address(); any.close(() => ok(typeof a === "object" && a ? a.port : 0)); }); });
    probe.listen(want, "127.0.0.1", () => probe.close(() => ok(want)));
  });
}
const openLink = (link: string) => {
  if (process.platform === "darwin") spawn("open", [link], { stdio: "ignore", detached: true }).unref();
  else if (process.platform === "linux") spawn("xdg-open", [link], { stdio: "ignore", detached: true }).unref();
};

/**
 * Runs the page server under Node's watcher, so it restarts by itself when muninn's code is rebuilt.
 * The token and port are fixed for the whole run, so an open tab keeps working across restarts and reloads itself.
 */
export async function serve(args: string[]) {
  const portArg = args.indexOf("--port");
  const want = portArg >= 0 ? Number(args[portArg + 1]) : 4747;
  if (process.env.MUNINN_UI_CHILD || args.includes("--no-watch")) return serveNow(args, want);
  const token = randomBytes(18).toString("base64url");
  const port = await freePort(want);
  const dist = join(dirname(fileURLToPath(import.meta.url)), "..");
  const cli = join(dist, "cli.js");
  const child = spawn(process.execPath, ["--watch-path", dist, "--watch-preserve-output", cli, "ui", ...args.filter((a) => a !== "--detach")], {
    stdio: "inherit", env: { ...process.env, MUNINN_UI_CHILD: "1", MUNINN_UI_TOKEN: token, MUNINN_UI_PORT: String(port) },
  });
  const link = `http://127.0.0.1:${port}/?t=${token}`;
  if (!args.includes("--no-open")) {
    for (let i = 0; i < 50; i++) { try { await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(200) }); break; } catch { await new Promise((r) => setTimeout(r, 100)); } }
    openLink(link);
  }
  await new Promise<void>((done) => child.on("exit", () => done()));
}

async function serveNow(args: string[], want: number) {
  const db = await openDb();
  const token = process.env.MUNINN_UI_TOKEN || randomBytes(18).toString("base64url");
  const here = repoIdentity(process.cwd());
  await adoptRepo(db, here, process.cwd());
  // List every repo you have sessions in, straight from the logs, so the picker doesn't wait for a scan.
  const listReposFromLogs = async () => {
    try { const { reposInLogs } = await import("../logs/discover.js"); for (const [id, dir] of reposInLogs()) await ensureRepo(db, id, dir); }
    catch { /* the picker still has what muninn already knew */ }
  };
  setInterval(() => void checkScan(db).catch(() => {}), 5000).unref();
  // Read the session logs once now, so the first "Is it helping?" doesn't wait on them.
  for (const r of [null, here]) void routes["GET /api/impact"]!(db, new URLSearchParams(r ? { repo: r } : {}), {}).catch(() => {});
  await listReposFromLogs();
  setInterval(listReposFromLogs, 10 * 60_000).unref();
  const port = process.env.MUNINN_UI_PORT ? Number(process.env.MUNINN_UI_PORT) : want;
  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const send = (code: number, body: unknown, type = "application/json") => {
      res.writeHead(code, { "content-type": type, "cache-control": "no-store", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer" });
      res.end(type === "application/json" ? JSON.stringify(body) : String(body));
    };
    if (req.headers.host && !/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(req.headers.host)) return send(403, { error: "Wrong host." });
    if (req.method === "GET" && url.pathname === "/") {
      if (!same(url.searchParams.get("t") ?? "", token)) return send(403, "Open the link muninn printed in the terminal.", "text/plain");
      return send(200, page().replace("__TOKEN__", token).replace("__REPO__", JSON.stringify(here)), "text/html; charset=utf-8");
    }
    if (req.method === "GET" && /^\/(?:hare\.js|tokens\.css|bundle\.css|sn\.css|fonts\/[\w-]+\.woff2)$/.test(url.pathname)) {
      const file=join(dirname(PAGE_PATH),url.pathname);
      if(!existsSync(file))return send(404,"Missing asset","text/plain");
      res.writeHead(200,{"content-type":file.endsWith(".js")?"text/javascript":file.endsWith(".css")?"text/css":"font/woff2"});
      res.end(readFileSync(file));return;
    }
    if (!same(String(req.headers["x-muninn-token"] ?? ""), token)) return send(403, { error: "Missing token." });
    // The answer as it happens: one JSON line per stage (searching, what was found, writing), then the answer.
    if (req.method === "POST" && url.pathname === "/api/answer-stream") {
      res.writeHead(200, { "content-type": "application/x-ndjson", "cache-control": "no-store", "x-content-type-options": "nosniff" });
      const line = (o: unknown) => { if (!res.writableEnded) res.write(JSON.stringify(o) + "\n"); };
      // The stream has already sent HTTP headers. Finish it with a final error
      // record while the writer completes the turn and records its usage.
      const timer = setTimeout(() => {
        line({ stage: "error", error: "That took too long. The answer may still arrive. Check your past questions." });
        res.end();
      }, 15_000);
      const runner = pickRunner("background");
      try {
        if (!runner) throw new Error("Choose an LLM in Settings in muninn ui.");
        const b = JSON.parse((await readBody(req)) || "{}");
        const r = await askInThread(db, String(b.q ?? ""), b.repo || null, runner, await embed(), b.thread ? String(b.thread) : null, line);
        line({ stage: "done", ...r.answer, sources: await withLinks(db, r.answer.sources), thread: r.thread });
      } catch (e) { line({ stage: "error", error: e instanceof Error ? e.message : String(e) }); }
      finally {
        clearTimeout(timer);
        if (!res.writableEnded) res.end();
        if (runner) await saveUsage(db, runner, "answer").catch(() => {});
      }
      return;
    }
    const lesson = url.pathname.match(/^\/api\/lessons\/([a-f0-9-]+)\/(check|remove|edit)$/i);
    if (lesson) url.searchParams.set("id", lesson[1]!);
    const wrong = url.pathname.match(/^\/api\/sessions\/([^/]+)\/wrong$/);
    const path = wrong ? "/api/sessions/:id/wrong" : lesson ? `/api/lessons/:id/${lesson[2]}` : url.pathname;
    const h = routes[`${req.method} ${path}`];
    if (!h) return send(404, { error: "Not found." });
    try {
      if (wrong) url.searchParams.set("id", decodeURIComponent(wrong[1]!));
      const handle = async () => {
        let body;
        try { body = req.method === "POST" ? JSON.parse((await readBody(req)) || "{}") : {}; }
        catch { throw new Error("Couldn't read the request."); }
        return h(db, url.searchParams, body);
      };
      const result = await routeResponse(handle(), req.method!);
      send(result.code, result.body);
    } catch (e) { send(400, { error: e instanceof Error ? e.message : String(e) }); }
  });
  await new Promise<void>((ok) => {
    server.once("error", () => { server.listen(0, "127.0.0.1", ok); });
    server.listen(port, "127.0.0.1", ok);
  });
  const addr = server.address();
  const link = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : port}/?t=${token}`;
  console.log(`muninn is open at ${link}\nIt updates by itself when muninn changes. Press Ctrl+C to stop.`);
  // Under the watcher the parent opens the browser once; on its own, open it here.
  if (!process.env.MUNINN_UI_CHILD && !args.includes("--no-open")) openLink(link);
  await new Promise(() => { /* runs until Ctrl+C */ });
}
