import { agentName } from "../src/actor.js";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { parseHTML } from "linkedom";
import { afterEach, expect, it, vi } from "vitest";
import { routes, routeResponse } from "../src/ui/server.js";
import { openDb } from "../src/store/db.js";
import { createLesson } from "../src/store/lessons.js";
import { useHome } from "./helpers.js";

const html = readFileSync("src/ui/public/index.html","utf8");
const source = html.replace("/* agentName */", () => agentName.toString()).split("<script>")[1]!.split("onhashchange =")[0]!;
const artwork = readFileSync("src/ui/public/hare.js","utf8");
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

function browser(hash: string, override: Record<string, unknown> = {}) {
  const { document } = parseHTML(html);
  const location = { hash: "#" + hash, search:"" };
  const lesson = { id:"a", text:"Check the tests", evidence:[], sessionsTold:[], history:[], triggers:[], tools:[] };
  const replies: Record<string,unknown> = {
    settings:{who:"Test",ignored:[],writerStates:[],lastTold:[],key:{},kept:{},usage:[]},
    scan:{}, proposals:{waiting:[]}, impact:{counts:{worked:0,came_back:0,too_early:1},lessons:[]},
    board:{agents:[],waiting:[],last:[],tasks:[],asks:[]}, worktrees:{trees:[],clashes:[]},
    lesson, lessons:[lesson], plan:{branch:"main",plan:{open:[],decisions:[]},notes:[],runs:[]},
    run:{start:"2026-01-01",end:"2026-01-02",agents:1,subs:0,problems:[],lanes:[],records:[],told:[],asks:[]},
    thread:{turns:[]}, ...override,
  };
  const fetch = vi.fn(async (path:string, init:RequestInit) => {
    const url = new URL(path,"http://localhost");
    const key = url.pathname.slice(5);
    if (key === "decide") lesson.text = JSON.parse(String(init.body)).text;
    const result = url.searchParams.has("batch") || key === "proposals" && url.searchParams.has("all") ? [] : replies[key] ?? [];
    return {ok:true,json:async () => typeof result === "function" ? result(init) : result};
  });
  const scrollTo = vi.fn();
  const ui = runInNewContext(artwork + source + "\n({ load, api, act, refresh, perform })", {
    document, location, fetch, AbortController, setTimeout, clearTimeout, URLSearchParams, scrollTo,
    matchMedia: () => ({matches:true}), localStorage:{}, sessionStorage:{}, performance,
    requestAnimationFrame:vi.fn(),
  });
  return { ...ui, document, location, fetch, scrollTo, replies, main:document.querySelector("main")! };
}
it.each(["home","agents","run/a","review","lessons","lesson/a","branches","branches/shop/main","connections","settings","ask","ask/a"])("finishes %s",async hash => {
  const b = browser(hash);
  await b.load();
  expect(b.main.textContent!.trim()).not.toBe("");
  expect(b.main.textContent).not.toMatch(/Still loading|Couldn't load|could not load/);
  expect(b.main.querySelector('.sn-skel,[aria-busy="true"]')).toBeNull();
});
it("aborts a hung response body and explains the delay",async () => {
  vi.useFakeTimers();
  const b = browser("lessons",{impact:({signal}:RequestInit) => new Promise((_,fail) => signal!.addEventListener("abort",fail))});
  const result = expect(b.api("impact")).rejects.toThrow("muninn took too long to answer.");
  await vi.advanceTimersByTimeAsync(20000);
  await result;
});
it("shows lessons while results are slow and ignores a reply after navigation",async () => {
  vi.useFakeTimers();
  let finish!: (value:unknown) => void;
  const b = browser("lessons",{impact:new Promise(resolve => finish = resolve)});
  const done = b.load();
  await vi.advanceTimersByTimeAsync(149);
  expect(b.main.textContent).toContain("Check the tests");
  expect(b.main.querySelector(".sn-skel")).toBeNull();
  await vi.advanceTimersByTimeAsync(1);
  expect(b.main.querySelector(".sn-skel")).toBeTruthy();
  await vi.advanceTimersByTimeAsync(850);
  expect(b.main.textContent).toContain("Still loading lesson results");
  expect(b.main.querySelector('[data-pose="run"]')).toBeTruthy();
  b.location.hash = "#settings";
  await b.load();
  const before = b.main.innerHTML;
  finish({});
  await done;
  expect(b.main.innerHTML).toEqual(before);
});
it("retries only the failed part and preserves the list",async () => {
  const b = browser("lessons",{impact:() => { throw Error(); }});
  await b.load();
  const list = b.main.querySelector(".sn-lesson");
  expect(b.main.textContent).toContain("Couldn't load lesson results.");
  b.replies.impact = {counts:{},lessons:[]};
  b.fetch.mockClear();
  await b.act("retry-part","impact");
  expect(b.fetch).toHaveBeenCalledTimes(1);
  expect(b.main.querySelector(".sn-lesson")).toBe(list);
  expect(b.main.textContent).not.toContain("Couldn't load");
});
it("saves in place without replacing the evidence, scrolling or reloading the shell",async () => {
  const b = browser("lesson/a");
  await b.load();
  const table = b.main.querySelector("table");
  b.fetch.mockClear();
  await b.act("edit");
  b.main.querySelector("#words").value = "Check the build";
  await b.act("save");
  expect(b.main.textContent).toContain("Check the build");
  expect(b.main.querySelector("table")).toBe(table);
  expect(b.main.querySelector(".sn-skel")).toBeNull();
  expect(b.scrollTo).toHaveBeenCalledTimes(1);
  expect(b.fetch.mock.calls.map(([url]:string[]) => url.split("?")[0])).toEqual(["/api/decide","/api/impact","/api/lesson"]);
});
it("bounds response time without stopping a late write",async () => {
  vi.useFakeTimers();
  let finish!: () => void;
  const work = new Promise<void>(resolve => finish = resolve);
  const get = routeResponse(work,"GET"), post = routeResponse(work,"POST");
  await vi.advanceTimersByTimeAsync(15000);
  expect(await get).toEqual({code:503,body:{error:"That took too long. Nothing was changed."}});
  expect(await post).toMatchObject({code:503,body:{error:expect.stringContaining("still finish")}});
  finish();
  await work;
});
it("shares warm results and invalidates them on a decision and a completed scan",async () => {
  useHome();
  vi.stubEnv("MUNINN_LOG_ROOT",process.env.MUNINN_HOME!);
  const db = await openDb();
  try {
    const id = await createLesson(db,{repo_id:null,text:"First words",status:"live",source:"manual",by:"person"});
    const q = new URLSearchParams();
    const impact = () => routes["GET /api/impact"]!(db,q,{});
    const first = await impact();
    expect(await impact()).toBe(first);
    await routes["POST /api/decide"]!(db,q,{id,action:"save",text:"Edited words"});
    expect(await impact()).toMatchObject({lessons:[{text:"Edited words"}]});
    await db.execute("INSERT OR REPLACE INTO meta VALUES ('last_learn','later')");
    await db.execute("UPDATE lessons SET status='retired'");
    const retired = await impact();
    expect(retired).toMatchObject({lessons:[]});
    // A scan alone keeps giving the last result while the logs are read again, then swaps in the new one.
    await db.execute("INSERT OR REPLACE INTO meta VALUES ('last_learn','even later')");
    expect(await impact()).toBe(retired);
    await vi.waitFor(async () => expect(await impact()).not.toBe(retired));
  } finally { db.close(); }
});

it("shows a cached page immediately and keeps it on a failed refresh",async () => {
  const b = browser("lessons");
  await b.load();
  b.location.hash = "#settings";
  await b.load();
  b.replies.lessons = () => { throw Error(); };
  b.location.hash = "#lessons";
  const done = b.load();
  expect(b.main.textContent).toContain("Check the tests");
  expect(b.main.querySelector('[data-part="lessons"]').classList.contains("sn-progress")).toBe(true);
  await done;
  expect(b.main.textContent).toContain("Check the tests");
  expect(b.main.textContent).toContain("Couldn't load lessons.");
});

it("delays the working label, then leaves the key test result beside the same input",async () => {
  vi.useFakeTimers();
  let finish!: (r:unknown) => void;
  const b = browser("settings",{"key-test":new Promise(resolve => finish = resolve)});
  await b.load();
  const button = b.main.querySelector('[data-action="key-test"]');
  const input = b.main.querySelector("#api-key");
  b.fetch.mockClear();
  const done = b.perform(() => b.act("key-test"),button);
  expect(button.disabled).toBe(true);
  await vi.advanceTimersByTimeAsync(149);
  expect(button.dataset.working).toBeUndefined();
  await vi.advanceTimersByTimeAsync(1);
  expect(button.dataset.working).toBe("Testing…");
  finish({words:"The key works."});
  await done;
  expect(button.disabled).toBe(false);
  expect(b.fetch).toHaveBeenCalledTimes(1);
  await b.refresh(["base"]);
  expect(b.main.querySelector("#api-key")).toBe(input);
  expect(b.main.querySelector("#key-result").textContent).toBe("The key works.");
});

it("keeps a draft when a late clash check arrives",async () => {
  vi.useFakeTimers();
  let finish!: (r:unknown) => void;
  const a = {name:"builder",repo:"shop",doing:"Ready?",state:"waiting",at:"2026-12-18"};
  const b = browser("agents",{board:{agents:[a],waiting:[a],tasks:[],last:[],asks:[]},
    worktrees:new Promise(resolve => finish = resolve)});
  const done = b.load();
  await vi.advanceTimersByTimeAsync(1100);
  const field = b.main.querySelector("textarea");
  field.value = "Wait for me";
  finish({clashes:[]});
  await done;
  expect(b.main.querySelector("textarea")).toBe(field);
  expect(field.value).toBe("Wait for me");
  expect(b.main.textContent).not.toContain("Still loading");
});

it("shares the accessible timeline across views and uses the Alert hare only for the question",async () => {
  const now = Date.now(), from = now-10800000;
  const a = {name:"testing",repo:"shop",doing:"Ship?",state:"waiting",at:new Date(now).toISOString(),question:0};
  const marks = [{kind:"decision",at:from+1000,text:"the testing agent chose <staging>"},
    {kind:"waiting",at:now,text:"the testing agent asks — Ship?",question:0}];
  const timeline = {now,from,to:now,rows:[{start:from-3000,end:now,startsBefore:true,name:"testing",depth:0,marks}]};
  const b = browser("agents",{board:{agents:[a],waiting:[a],tasks:[],last:[],asks:[],timeline,done:{count:1,items:[{title:"Built",at:now,who:"the builder agent"}]}}});
  await b.load();
  expect(b.main.querySelectorAll('.sn-time [data-pose="alert"]')).toHaveLength(1);
  expect(b.main.querySelector('.sn-event--waiting')?.dataset.action).toBe("above");
  expect(b.main.querySelector('.sn-seg.cut-left')).toBeTruthy();
  const mark = b.main.querySelector("button.sn-event--decision")!;
  b.document.onfocusin({target:mark});
  expect(b.main.querySelector(".sn-readout")?.textContent).toContain("The testing agent chose <staging>");
  await b.act("view","task");
  expect(b.main.querySelectorAll(".sn-time button.sn-event")).toHaveLength(2);
  expect(b.main.textContent).toContain("Done today · 1 item");
  await b.act("earlier");
  expect(b.fetch.mock.calls.at(-1)?.[0]).toContain("to="+from);
});

it("starts the clash check after the board arrives",async () => {
  let finish!: (r:unknown) => void;
  const b = browser("agents",{board:new Promise(resolve => finish = resolve)});
  const done = b.load();
  expect(b.fetch.mock.calls.some(([url]) => url.includes("worktrees"))).toBe(false);
  finish({agents:[],waiting:[],tasks:[],last:[],asks:[]});
  await done;
  expect(b.fetch.mock.calls.some(([url]) => url.includes("clashes=1"))).toBe(true);
});
