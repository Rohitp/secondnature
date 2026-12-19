import { aiOutWords } from "../src/learn/writer.js";
import { agentName } from "../src/actor.js";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Script } from "node:vm";
import { describe, expect, it } from "vitest";

/** The page is one file with one big script: a name declared twice stops all of it, leaving a blank page. */
describe("the muninn page's script", () => {
  it("parses, so the page can run at all", () => {
    const html = readFileSync(join(import.meta.dirname, "..", "src", "ui", "public", "index.html"), "utf8");
    const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]!.replace(/__REPO__|__TOKEN__/g, "null"));
    expect(scripts.length).toBeGreaterThan(0);
    for (const code of scripts) expect(() => new Script(code)).not.toThrow();
  });
});

// Exercise the actual renderers without starting the page's background polling.
function render(expression: string) {
  const html = readFileSync(join(import.meta.dirname, "../src/ui/public/index.html"), "utf8");
  const source = html.replace("/* agentName */", () => agentName.toString()).split("<script>")[1]!.split("onhashchange =")[0]!;
  return new Script(source + `
    data = {
      added: [{ id: "abcdef", agent_name: "<builder>", text: "Use <test>", why: "Avoid <prod>",
        triggers: ["<push>"], added: { tool: "codex", quote: "Use <fake>", created_at: "2026-12-18" } }],
      working: [], recent: [], impact: { counts: {} }
    };
    ${expression}
  `).runInNewContext({
    URLSearchParams, location: { search: "" }, localStorage: {}, sessionStorage: {},
    document: { querySelector: () => null, documentElement: { dataset: {} } }, matchMedia: () => ({}),
  });
}

it("counts both Review queues on Home and puts waiting agents first", () => {
  expect(render("queue = [{}]; home()")).toContain("1 suggestion to review and 1 lesson added by agents to check.");
  expect(render('data.working = [{ state: "waiting", from: "note", doing: "Which repo?" }]; home()'))
    .toContain('class="sn-next__say">Which repo?</h1>');
  expect(render("data.added = []; home()")).toContain("Nothing needs you.");
});

it("escapes the agent card and only shows it while lessons need checking", () => {
  const card = render("review()");
  expect(card).toContain("Added by agents · not checked yet");
  expect(card).toContain("Codex");
  for (const value of ["builder", "test", "prod", "push", "fake"])
    expect(card).toContain("&lt;" + value + "&gt;");
  expect(render("data.added = []; review()")).not.toContain("Added by agents");
  expect(render('working([{ name: "builder", from: "log", doing: "Private chat" }])'))
    .toContain("The builder agent: working, no note yet");
});

it("keeps the question above both views, escapes picks and shows the delivery receipt", () => {
  const setup = `
    const a = {state:"waiting", name:"<fixer>", tool:"codex", doing:"<question>", at:"2026-12-18", options:["<fake>"], repo:"shop", branch:"main"};
    data.board = { agents:[a], waiting:[a], last:[], tasks:[], asks:[] };
  `;
  for (const view of ["homeNext()", "agents()", "byTask = true; agents()"]) {
    const html = render(setup + view);
    expect(html).toContain("Send to the &lt;fixer&gt; agent");
    expect(html).toContain("&lt;fake&gt;");
    expect(html).not.toMatch(/<fake>|<question>|<fixer>/);
  }
  expect(render(setup + 'a.options = []; agents()')).not.toContain('data-action="pick-answer"');
  expect(render(setup + 'a.sent = a.at; agents()')).toContain("Not delivered yet");
  expect(render(setup + 'a.sent = a.delivered = a.at; a.state = "working"; data.board.waiting = []; agents()')).toContain("Delivered when it next acted");
});

it("renders run steps with escaped session and step references for corrections", () => {
  const html = render(`data.run = {start:"2026-12-18",end:"2026-12-19",agents:1,subs:0,problems:[],records:[],told:[],asks:[],
    lanes:[{role:"<builder>",steps:[{session:'"<id>',at:"2026-12-18",text:"Ran <test>"}],segments:[]}]};run()`);
  expect(html).toContain('data-wrong="&quot;&lt;id&gt;"');
  expect(html).toContain('data-step="2026-12-18 · Ran &lt;test&gt;"');
  expect(html).not.toMatch(/<test>|<builder>/);
});

it("names the coding agent on Review and the LLM in the paused notice", () => {
  for (const [provider, tool, label] of [["claude", "claude-code", "Claude Code"], ["codex", "codex", "Codex"]] as const) {
    const card = render(`data.added[0].agent_name = "${provider}"; data.added[0].added.tool = "${tool}"; review()`);
    expect(card).toContain(`A ${label} agent ·`);
    const words = aiOutWords({ provider, kind: "auth", at: "", until: "", reason: "" });
    const notice = render(`page = "home"; notice({blocked:true, words:${JSON.stringify(words)}}, false)`);
    expect(notice).toContain("The LLM that writes lessons is paused");
    expect(notice).toContain(label.split(" ")[0] + "&#39;s login has expired");
    for (const html of [card, notice])
      expect(html.replace(/<[^>]+>/g, "")).not.toMatch(/\b(?:Claude(?: Code)?|Codex) (?:added|wrote|is|has|failed)\b/i);
  }
  expect(render('data.added[0].agent_name = "reviewer"; review()')).toContain("The review agent ·");
});
