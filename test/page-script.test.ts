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
  const source = html.split("<script>")[1]!.split("onhashchange =")[0]!;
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
    .toContain("builder: working, no note yet");
});
