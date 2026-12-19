import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { readdirSync, readFileSync } from "node:fs";
import { openDb } from "../src/store/db.js";
import { useHome, write } from "./helpers.js";
import { routes } from "../src/ui/server.js";
import { recentNotes, setNote } from "../src/plan/live.js";
import { deliver } from "../src/deliver/hook.js";
import { callTool } from "../src/mcp/server.js";
import { repoIdentity } from "../src/repo/identity.js";
import { askSentence, board } from "../src/ui/board.js";
import { runPage } from "../src/ui/run.js";
import { tasks, taskAction } from "../src/store/board.js";
import { createLesson } from "../src/store/lessons.js";

let db: Awaited<ReturnType<typeof openDb>>, root: string, repo: string;
beforeEach(async () => {
  root = useHome();
  vi.stubEnv("MUNINN_LOG_ROOT", root);
  execFileSync("git",["init","-q","-b","main",root]);
  repo = repoIdentity(root)!;
  db = await openDb();
  await db.execute({sql:"INSERT INTO repos VALUES (?, '[]', 0)", args:[repo]});
});
afterEach(() => { db.close(); vi.unstubAllEnvs(); });
const note = (session: string | null) => setNote(db,{repo_id:repo,branch:"main",who:"builder",state:"waiting",session,text:"Which provider?",options:["Fake","Test"]});
const send = (at:string) => routes["POST /api/answers"]!(db,new URLSearchParams(),{repo,branch:"main",who:"builder",at,text:"Fake",session:"wrong"});
const tool = (name:string,args:Record<string,unknown>={}) => callTool(db,name,{repo,branch:"main",...args},async()=>null);

it("upgrades a populated version 32 database without losing notes",async () => {
  db.close();
  useHome();
  db = await openDb({migrate:false});
  const path = "src/store/migrations";
  for (const f of readdirSync(path).sort().filter(f => parseInt(f) <= 32))
    await db.executeMultiple(readFileSync(join(path,f),"utf8"));
  await db.executeMultiple("INSERT INTO meta VALUES ('schema_version','32'); INSERT INTO plan_notes VALUES ('shop','main','builder','working','Still here','now');");
  db.close();
  db = await openDb();
  expect((await db.execute("SELECT * FROM plan_notes")).rows[0]).toMatchObject({text:"Still here",session:null,options:null});
  expect((await db.execute("SELECT value FROM meta WHERE key='schema_version'")).rows[0]?.value).toBe("34");
});

it.each(["PostToolUse","UserPromptSubmit","SessionStart"])("delivers once on %s and clears waiting",async hook_event_name => {
  const n = await note("s");
  await send(n.at);
  await expect(send(n.at)).rejects.toThrow("already");
  const input = {hook_event_name,session_id:"s",cwd:root,role:"builder"};
  expect(await deliver(db,"codex",{...input,session_id:"wrong"}) || "").not.toContain("Fake");
  expect((await board(db,repo)).waiting).toHaveLength(1);
  expect(await deliver(db,"codex",input)).toContain("The engineer answered your question: Fake");
  expect(await deliver(db,"codex",input) || "").not.toContain("Fake");
  expect((await board(db,repo)).waiting).toHaveLength(0);
  expect((await db.execute("SELECT delivered_via FROM answers")).rows[0]?.delivered_via).toBe(hook_event_name);
});

it("matches an unbound question by repo, branch and role only",async () => {
  await send((await note(null)).at);
  const input = {hook_event_name:"PostToolUse",session_id:"s",agent_type:"builder",cwd:root};
  expect(await deliver(db,"claude-code",{...input,agent_type:"other"}) || "").not.toContain("Fake");
  execFileSync("git",["-C",root,"symbolic-ref","HEAD","refs/heads/other"]);
  expect(await deliver(db,"claude-code",input) || "").not.toContain("Fake");
  execFileSync("git",["-C",root,"symbolic-ref","HEAD","refs/heads/main"]);
  expect(await deliver(db,"claude-code",input)).toContain("Fake");
  expect(await deliver(db,"claude-code",input) || "").not.toContain("Fake");
});

it("binds a question to its caller, rejects a stale answer and takes the answer once",async () => {
  vi.stubEnv("CLAUDE_CODE_SESSION_ID","thread");
  await tool("plan_note",{who:"builder",state:"waiting",text:"Which provider?",options:["Test"]});
  const w = (await board(db,repo)).waiting[0]!;
  expect(w).toMatchObject({session:"thread",options:["Test"]});
  await expect(send("old")).rejects.toThrow("changed");
  await send(w.at!);
  vi.stubEnv("CLAUDE_CODE_SESSION_ID","other");
  expect(await tool("check_answers",{who:"builder"})).toBe("No answer yet.");
  vi.stubEnv("CLAUDE_CODE_SESSION_ID","thread");
  expect(await tool("check_answers")).toContain("Fake");
  expect(await tool("check_answers")).toBe("No answer yet.");
});

it("renews a claim, expires exactly at 30 min, and protects the next holder",async () => {
  const now = Date.now()-60*60000, title = "Fix zero";
  const act = (session:string,min:number,action="claim_task") => taskAction(db,action,repo,"main",session,"shop",{title,who:session,task:title,text:"Testing"},now+min*60000);
  await act("a",0);
  await act("a",20,"task_note");
  await expect(act("b",49)).rejects.toThrow("held");
  expect((await tasks(db,repo,now+50*60000))[0]?.status).toBe("expired");
  await act("b",50);
  await expect(act("a",51,"finish_task")).rejects.toThrow("claim");
  await act("b",52,"release_task");
  expect((await tasks(db,repo))[0]?.status).toBe("open");
  await tool("claim_task",{title,who:"qa"});
  await tool("finish_task",{task:title,note:"Passed"});
  expect((await tasks(db,repo))[0]).toMatchObject({status:"done",notes:[{who:"a",text:"Testing"},{who:"qa",text:"Passed"}]});
});

it("shows the waiting agent first, its parent, and a run with grouped commands, a folded wait and plain questions",async () => {
  const start = Date.now()-15*60000;
  const at = (m:number) => new Date(start+m*60000).toISOString();
  const sessions = ["coordinator","builder"].map((role,i) => ({id:role,role,tool:"claude-code",branch:"main",started_at:at(0),ended_at:at(14),parent_session:i ? "coordinator" : null}));
  const run = {id:"r", repo_id:repo,started_at:at(0),ended_at:at(14),sessions,handoffs:[
    {from_role:"builder",to_role:"reviewer",at:at(4),kind:"handoff"},
    {from_role:"reviewer",to_role:"builder",at:at(12),kind:"review_rejected",note:"Missing test"}]};
  await db.execute({sql:"INSERT INTO runs VALUES ('r',?,?,?,1,?)",args:[repo,at(0),at(14),JSON.stringify(run)]});
  await note("builder");
  const b = await routes["GET /api/board"]!(db,new URLSearchParams({repo}),{});
  expect(b).toMatchObject({waiting:[{name:"builder"}],agents:[{parent:"coordinator"},{name:"coordinator"}],last:[]});
  const file = join(root,"builder.jsonl");
  write(file,Array.from({length:6},(_,i)=>[
    {type:"assistant",timestamp:at(i/2),message:{content:[{type:"tool_use",name:"Bash",id:String(i),input:{command:"pnpm test --run"}}]}},
    {type:"user",timestamp:at(i/2),message:{content:[{type:"tool_result",tool_use_id:String(i),is_error:i<5,content:"private output"}]}}
  ]).flat());
  await db.execute({sql:"INSERT INTO session_files(file,session,tool,size) VALUES (?,'builder','claude-code',1)",args:[file]});
  await db.execute({sql:"INSERT INTO agent_queries(id,ts,repo,session,tool,surface,query,results,ms) VALUES ('q',?,?,'builder','local-agent-mode-muninn','search_history','refund limit',3,1)",args:[at(1),repo]});
  const lesson = await createLesson(db,{repo_id:repo,source:"manual",by:"person",status:"live",text:"Check zero."});
  await db.execute({sql:"INSERT INTO deliveries(id,ts,session,event,tool,lesson_id,outcome) VALUES ('d',?,'builder','SessionStart','codex',?,'sent')",args:[at(0),lesson]});
  await db.execute({sql:"INSERT INTO feedback VALUES ('f',?,?,NULL,'builder','helped')",args:[at(2),lesson]});
  const page = await routes["GET /api/run"]!(db,new URLSearchParams({repo,id:"r"}),{}) as NonNullable<Awaited<ReturnType<typeof runPage>>>;
  expect(page.told[0]?.help).toContain("Yes");
  expect(page.lanes[1]?.steps).toEqual(expect.arrayContaining([
    expect.objectContaining({text:"Ran pnpm test --run 6 times, 5 failed."}),
    expect.objectContaining({text:"Waited 8 min for the review agent.",until:at(12)})]));
  expect(page.asks[0]?.text).toBe("The builder agent searched past sessions for “refund limit” and found 3 matches.");
  expect(JSON.stringify(page)).not.toMatch(/local-agent-mode|search_history|private output/);
  expect(askSentence({surface:"mcp__private",query:"get_runs",branch:null,results:0},"local-agent-mode-muninn")).toBe("An agent asked muninn for help.");
});

it("delivers on the next Antigravity invocation even without a typed prompt", async () => {
  const { antigravityHook } = await import("../src/deliver/antigravity-hook.js");
  await send((await note("conv")).at);
  const input = {conversationId:"conv",workspacePaths:[root]};
  const output = await antigravityHook(db,"PreInvocation",input);
  expect(JSON.parse(output!).injectSteps[0].systemMessage.systemMessage).toBe("The engineer answered your question: Fake");
  expect(await antigravityHook(db,"PreInvocation",input)).toBeNull();
});

it("scopes decisions to the run branch and time, and keeps later step corrections", async () => {
  const start = "2026-12-01T10:00:00.000Z", end = "2026-12-01T10:30:00.000Z";
  const run = {id:"old",repo_id:repo,started_at:start,ended_at:end,handoffs:[],
    sessions:[{id:"session",role:"builder",branch:"main",tool:"codex",started_at:start,ended_at:end,commands:3,failed_commands:1}]};
  await db.execute({sql:"INSERT INTO runs VALUES ('old',?,?,?,0,?)",args:[repo,start,end,JSON.stringify(run)]});
  for (const [id,branch,at] of [["included","main",start],["other branch","other",start],["too late","main","2026-12-02"]])
    await db.execute({sql:"INSERT INTO records(id,repo_id,branch,kind,text,why,who,tool,created_at) VALUES (?,?,?,'decision',?,'why','builder','codex',?)",args:[id,repo,branch,id,at]});
  await routes["POST /api/sessions/:id/wrong"]!(db,new URLSearchParams({id:"session"}),{text:"Check first.",step:"Ran test"});
  const result = await runPage(db,"old",repo);
  expect(result?.going).toBe(false);
  expect(result?.records.map(r => r.text)).toEqual(["included","Check first."]);
  expect(result?.lanes[0]?.steps).toMatchObject([{text:"Ran 3 commands, 1 failed. The log is unavailable."}]);
  expect(await runPage(db,"old","another")).toBeNull();
});

it("keeps an unanswered question up for a week, not forever", async () => {
  await db.execute({ sql: "INSERT INTO plan_notes (repo_id,branch,who,state,text,at) VALUES (?,'main','old','waiting','Which one?',?),(?,'main','new','waiting','Which two?',?)",
    args: [repo, new Date(Date.now() - 8 * 86_400_000).toISOString(), repo, new Date(Date.now() - 3 * 86_400_000).toISOString()] });
  expect((await recentNotes(db, repo)).map(n => n.who)).toEqual(["new"]);
});

it("hooks skip answer lookups when nothing is queued", async () => {
  expect(await deliver(db, "claude-code", { hook_event_name: "UserPromptSubmit", session_id: "s", cwd: root, prompt: "hi" }) ?? "").not.toMatch(/answered your question/);
  const { hasPendingAnswers } = await import("../src/store/board.js");
  expect(await hasPendingAnswers(db)).toBe(false);
  const n = await note("s");
  await send(n.at);
  expect(await hasPendingAnswers(db)).toBe(true);
});
