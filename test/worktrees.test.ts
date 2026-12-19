import { execFileSync } from "node:child_process";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { deliver } from "../src/deliver/hook.js";
import { setNote, slugOf } from "../src/plan/live.js";
import { addItem, setPlanStatus } from "../src/plan/plan.js";
import { repoIdentity } from "../src/repo/identity.js";
import { listWorktrees, removeCommand } from "../src/repo/worktrees.js";
import { openDb } from "../src/store/db.js";
import { createLesson, ensureRepo } from "../src/store/lessons.js";
import { record } from "../src/store/records.js";
import { routes } from "../src/ui/server.js";
import { worktrees } from "../src/ui/worktrees.js";
import { tmp, useHome, write } from "./helpers.js";

let db: Awaited<ReturnType<typeof openDb>>, root: string, repo: string, builder: string, fixer: string;
const git = (cwd: string,...args: string[]) => execFileSync("git",["-C",cwd,...args],{encoding:"utf8"}).trim();
const commit = (cwd: string) => {
  git(cwd,"add","-A");
  git(cwd,"commit","-qm","change");
};
const file = "shared file.ts";
beforeEach(async () => {
  vi.stubEnv("MUNINN_LOG_ROOT",useHome());
  const base = realpathSync(tmp());
  root = join(base,"shop");
  builder = join(base,"builder's work");
  fixer = join(base,"fixer");
  mkdirSync(root);
  git(root,"init","-q","-b","main");
  git(root,"config","user.name","Test");
  git(root,"config","user.email","test@example.org");
  git(root,"config","commit.gpgsign","false");
  writeFileSync(join(root,file),"start");
  commit(root);
  git(root,"worktree","add","-q","-b","topic",builder);
  git(root,"worktree","add","-q","-b","fix",fixer);
  repo = repoIdentity(root)!;
  db = await openDb();
  await ensureRepo(db,repo,root);
});
afterEach(() => { db.close(); vi.unstubAllEnvs(); });

it("lists main, detached and linked worktrees, separating committed, staged and untracked files",async () => {
  const head = git(fixer,"rev-parse","HEAD");
  git(fixer,"checkout","-q","--detach");
  writeFileSync(join(builder,file),"committed");
  commit(builder);
  writeFileSync(join(builder,"extra"),"staged");
  git(builder,"add","extra");
  mkdirSync(join(builder,"new"));
  writeFileSync(join(builder,"new","two words"),"untracked");
  writeFileSync(join(root,"readme"),"newer");
  commit(root);
  const trees = await listWorktrees(root);
  expect(trees).toHaveLength(3);
  expect(trees.find(t => t.main)).toMatchObject({path:root,branch:"main",behind:0,committed:[]});
  expect(trees.find(t => t.path === fixer)).toMatchObject({branch:null,head:head.slice(0,8),behind:1});
  expect(trees.find(t => t.path === builder)).toMatchObject({branch:"topic",behind:1,ahead:1,committed:[file],uncommitted:["extra","new/two words"]});
  expect(await listWorktrees(join(root,"gone"))).toEqual([]);
});

it("uses the default branch and only flags inactive linked trees with remaining work",async () => {
  git(root,"branch","-m","master");
  writeFileSync(join(builder,file),"done");
  commit(builder);
  writeFileSync(join(root,file),"main edit");
  const {trees,clashes} = await worktrees(db,repo);
  expect(clashes).toEqual([]);
  expect(trees.filter(t => t.command)).toMatchObject([{path:builder,base:"master",ahead:1,command:"git worktree remove '" + builder.replace("'","'\\''") + "'"}]);
  expect(removeCommand("/tmp/safe")).toBe("git worktree remove /tmp/safe");
});

it("matches nested session folders and sends a validated merge order to the coordinator",async () => {
  git(root,"switch","-qc","feature");
  writeFileSync(join(builder,file),"committed");
  commit(builder);
  writeFileSync(join(fixer,file),"dirty");
  const cwd = join(builder,"src");
  mkdirSync(cwd);
  const at = new Date().toISOString();
  write(join(process.env.MUNINN_LOG_ROOT!,"claude","projects",slugOf(cwd),"s.jsonl"),[
    {type:"user",sessionId:"s",cwd,timestamp:at,message:{role:"user",content:"Work on this"}},
  ]);
  await setNote(db,{repo_id:repo,branch:"feature",who:"builder",session:"s",text:"Finished",state:"done"});
  await setNote(db,{repo_id:repo,branch:"fix",who:"fixer",worktree:"fixer",text:"Fixing the limit",state:"working"});
  const q = new URLSearchParams({repo});
  const result = await routes["GET /api/worktrees"]!(db,q,{}) as Awaited<ReturnType<typeof worktrees>>;
  expect(result.clashes).toMatchObject([{first:"the builder agent",second:"the fixer agent",firstDirty:false,secondDirty:true,branch:"feature",file}]);
  expect(result.trees.find(t => t.path === fixer)?.command).toBeNull();
  const send = (id:string) => routes["POST /api/merge-order"]!(db,q,{repo,id,branch:"other"});
  await expect(send("invalid")).rejects.toThrow("clash");
  expect(result.clashes[0]!.sent).toBe(false);
  expect(await send(result.clashes[0]!.id)).toEqual({sent:true,branch:"feature"});
  // Sent stays sent when the page reloads.
  expect((await worktrees(db,repo)).clashes[0]!.sent).toBe(true);
  expect(await deliver(db,"claude-code",{cwd:root,hook_event_name:"SessionStart",source:"startup",agent_type:"coordinator"})).toContain("Merge the builder agent's change first, then the fixer agent's.");
});

it("shares identity and delivers repo lessons plus the checked-out branch's plan and decisions",async () => {
  const nested = join(root,".claude","worktrees","review");
  git(root,"worktree","add","-q","-b","review",nested);
  const lesson = await createLesson(db,{repo_id:repo,text:"Always check zero.",source:"manual",by:"person",status:"live"});
  await db.execute({sql:"UPDATE lessons SET always_on=1 WHERE id=?",args:[lesson]});
  for (const [cwd,branch] of [[nested,"review"],[builder,"topic"]] as const) {
    expect(repoIdentity(cwd)).toBe(repo);
    await addItem(db,repo,branch,"goal","Goal for " + branch);
    await record(db,repo,branch,{kind:"decision",text:"Decision for " + branch,why:"Tests",who:"builder"},"codex",null);
    const start = await deliver(db,"claude-code",{cwd,session_id:branch,hook_event_name:"SessionStart",source:"startup"});
    for (const text of ["Always check zero.","Goal for " + branch,"Decision for " + branch]) expect(start).toContain(text);
  }
});

it("returns the goal, latest note, attributed plan parts and matching runs",async () => {
  const at = new Date().toISOString(), branch = "topic";
  const handoff = {id:"h",repo_id:repo,branch,session:"s",tool:"codex",text:"Ready",created_at:at};
  await db.execute({sql:"INSERT INTO handoffs VALUES (?,?,?,?,?,?,?)",args:Object.values(handoff)});
  await setNote(db,{repo_id:repo,branch,session:"s",who:"builder",text:"Done",state:"done"});
  await addItem(db,repo,branch,"goal","Refunds",{handoff});
  await setPlanStatus(db,repo,branch,"Ready",false,"h");
  const run = {id:"run",repo_id:repo,started_at:at,ended_at:at,sessions:[{id:"s",role:"builder",branch,tool:"codex"}]};
  await db.execute({sql:"INSERT INTO runs VALUES (?,?,?,?,0,?)",args:["run",repo,at,at,JSON.stringify(run)]});
  const q = new URLSearchParams({repo,branch});
  expect(await routes["GET /api/branches"]!(db,q,{})).toMatchObject([{goal:"Refunds",who:"builder",text:"Done"}]);
  const author = {who:"builder",tool:"codex"};
  expect(await routes["GET /api/plan"]!(db,q,{})).toMatchObject({plan:{goal:author,status:author},runs:[{id:"run",going:false}]});
});

it("leaves worktrees nobody works in out of clashes, ignores expired activity and keeps other repos separate",async () => {
  for (const cwd of [builder,fixer]) {
    writeFileSync(join(cwd,file),"changed");
    writeFileSync(join(cwd,"shared.ts"),"new");
  }
  await setNote(db,{repo_id:repo,branch:"fix",who:"reviewer",text:"Reviewing",state:"working"});
  await setNote(db,{repo_id:repo,branch:"topic",who:"former",text:"Done",state:"done"});
  await db.execute("UPDATE plan_notes SET at='2001-01-01T00:00:00.000Z' WHERE who='former'");
  const result = await worktrees(db,null);
  // The builder's worktree has no agent in the last day: it's a leftover, not a clash.
  expect(result.clashes).toEqual([]);
  expect(result.trees.find(t => t.path === builder)?.command).toBe(removeCommand(builder));
  expect(result.trees.find(t => t.path === fixer)?.command).toBeNull();
  expect(await worktrees(db,"another")).toEqual({trees:[],clashes:[]});
  const q = new URLSearchParams({clashes:"1"});
  expect(await routes["GET /api/worktrees"]!(db,q,{})).toEqual({clashes:result.clashes});
});

it("keeps other results when a linked checkout breaks and uses origin's default branch",async () => {
  git(root,"branch","trunk");
  git(root,"update-ref","refs/remotes/origin/trunk","HEAD");
  git(root,"symbolic-ref","refs/remotes/origin/HEAD","refs/remotes/origin/trunk");
  writeFileSync(join(fixer,".git"),"gitdir: missing\n");
  const trees = await listWorktrees(root);
  expect(trees.find(t => t.path === builder)).toMatchObject({base:"trunk",behind:0});
  expect(trees.find(t => t.path === fixer)).toMatchObject({behind:null,committed:null,uncommitted:null});
});

it("doesn't call history two worktrees share a clash, only what each changed since they split",async () => {
  // Both worktrees start from a work branch that already changed the file.
  writeFileSync(join(builder,file),"work branch");
  commit(builder);
  git(fixer,"reset","-q","--hard",git(builder,"rev-parse","HEAD"));
  writeFileSync(join(builder,"builder.ts"),"own");
  commit(builder);
  writeFileSync(join(fixer,"fixer.ts"),"own");
  commit(fixer);
  for (const [who,branch] of [["builder","topic"],["fixer","fix"]]) await setNote(db,{repo_id:repo,branch,who,text:"Working on it",state:"working"});
  expect((await worktrees(db,repo)).clashes).toEqual([]);
  // A later change to the same file on both sides is one.
  writeFileSync(join(fixer,"builder.ts"),"also");
  commit(fixer);
  // The worktree list is kept for 30 s.
  const later = Date.now() + 31_000;
  vi.spyOn(Date,"now").mockReturnValue(later);
  expect((await worktrees(db,repo)).clashes).toMatchObject([{file:"builder.ts",count:1}]);
  vi.restoreAllMocks();
});
