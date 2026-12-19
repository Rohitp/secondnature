import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { aiOut, aiOutWords, pausedWriters, writersWords, saveUsage, noteOut, pickRunner, pickWriter, resetTime } from "../src/learn/writer.js";
import { saveSettings, home } from "../src/config.js";
import { tmp, useHome } from "./helpers.js";

/** A stand-in claude command: answers --version, then prints `reply` as its JSON result and exits with `code`. */
function standIn(reply: string, code: number) {
  const dir = tmp(), f = join(dir, "claude");
  writeFileSync(f, `#!/bin/sh\nif [ "$1" = "--version" ]; then echo 2.1.0; exit 0; fi\ncat >/dev/null\necho '${JSON.stringify({ type: "result", is_error: code !== 0, result: reply })}'\nexit ${code}\n`);
  chmodSync(f, 0o755);
  vi.stubEnv("PATH", `${dir}:${process.env.PATH}`);
}

beforeEach(() => {
  useHome();
  vi.stubEnv("MUNINN_WRITER", undefined);
  vi.stubEnv("ANTHROPIC_API_KEY", undefined);
  saveSettings({ writers: ["claude"] });
  standIn("ok", 0);
});
afterEach(() => vi.unstubAllEnvs());

describe("when the AI runs out of usage", () => {
  it("reads the reset time from what the client said, else waits an hour", () => {
    const now = new Date(2026, 10, 24, 10, 0);
    expect(resetTime("Claude AI usage limit reached|1764000000", now).getTime()).toBe(1764000000 * 1000);
    expect(resetTime("5-hour limit reached ∙ resets 3pm", now).getHours()).toBe(15);
    expect(resetTime("limit reached, resets 9am", now).getDate()).toBe(25);
    expect(resetTime("Credit balance is too low", now).getTime() - now.getTime()).toBe(3600_000);
  });

  it("only counts usage and credit errors, not other failures", () => {
    expect(noteOut("claude", "Credit balance is too low")).not.toBeNull();
    expect(noteOut("codex", "You exceeded your current quota, please check your plan and billing details.")).not.toBeNull();
    expect(noteOut("claude", "API Error: 529 Overloaded")).toBeNull();
    expect(noteOut("claude", "SyntaxError: bad JSON")).toBeNull();
  });

  it("pauses AI calls with plain words, lets scans go on without a writer, and clears once a call works", async () => {
    standIn("Claude AI usage limit reached|4102444800", 1);
    const runner = pickRunner("judge")!;
    expect(() => runner.run("hi")).toThrow(/The LLM that writes lessons is paused until about.*the Claude account is out of usage/);
    expect(aiOut()).toMatchObject({ provider: "claude", until: new Date(4102444800 * 1000).toISOString() });
    // The next call stops at once instead of running the client again.
    await expect(runner.runAsync!("hi")).rejects.toMatchObject({ name: "AiUnavailable" });
    expect(pickWriter()).toBeNull();
    expect(aiOutWords(aiOut()!)).toContain("Everything else keeps working");

    // Credits topped up and "Try again" pressed: the pause is cleared and a working call keeps it clear.
    const { clearAiOut } = await import("../src/learn/writer.js"); clearAiOut();
    standIn("ok", 0);
    expect(pickRunner("judge")!.run("hi")).toBe("ok");
    expect(existsSync(join(process.env.MUNINN_HOME!, "ai-out.json"))).toBe(false);
  });

  it("keeps the client's own words when it fails for another reason", () => {
    standIn("Invalid model name", 1);
    expect(() => pickRunner("judge")!.run("hi")).toThrow(/The LLM failed via Claude \(exit 1\): Invalid model name/);
    expect(aiOut()).toBeNull();
  });
});

describe("when the AI client's login has expired", () => {
  it("pauses with words that say how to sign in again, and keeps when it began across retries", () => {
    const o = noteOut("claude", "Failed to authenticate: OAuth session expired and could not be refreshed")!;
    expect(o.kind).toBe("auth");
    expect(aiOutWords(o)).toMatch(/login has expired.*claude auth login/);
    expect(aiOut()).toMatchObject({ kind: "auth" });
    const again = noteOut("claude", "Failed to authenticate: OAuth session expired")!;
    expect(again.at).toBe(o.at);
  });

  it("stops calls at once and tells agents their start note may be behind", async () => {
    standIn("Failed to authenticate: OAuth session expired and could not be refreshed", 1);
    const runner = pickRunner("judge")!;
    expect(() => runner.run("hi")).toThrow(/login has expired/);
    await expect(runner.runAsync!("hi")).rejects.toMatchObject({ name: "AiUnavailable" });
    const { handoffText } = await import("../src/handoff/handoff.js");
    const text = handoffText({ id: "h", repo_id: "r", branch: "main", session: "s", tool: "claude-code", text: "Did things.", created_at: new Date().toISOString() } as never);
    expect(text).toMatch(/^The LLM that writes notes is paused \(its login has expired\)/);
  });
});

function clients() {
  const dir = tmp();
  for (const name of ["claude", "codex"]) {
    writeFileSync(join(dir, name), `#!/bin/sh
[ "$1" = --version ] && exit 0
echo ${name} >> "$MUNINN_HOME/calls"
cat > "$MUNINN_HOME/${name}"
${name === "claude" ? "echo 'OAuth session expired' >&2; exit 1" : "cat \"$MUNINN_HOME/codex\""}
`, { mode: 0o755 });
  }
  vi.stubEnv("PATH", dir + ":" + process.env.PATH);
  saveSettings({ writers: [] });
}
it("orders installed clients and a usable key, respecting old preferences and off switches", () => {
  clients();
  expect(pickRunner()?.order).toEqual(["claude", "codex"]);
  vi.stubEnv("ANTHROPIC_API_KEY", "fake-secret");
  expect(pickRunner()?.order).toEqual(["claude", "codex", "api"]);
  saveSettings({ writer: "codex" });
  expect(pickRunner()?.order).toEqual(["codex", "claude", "api"]);
  vi.stubEnv("MUNINN_WRITER", "api");
  expect(pickRunner()?.order).toEqual(["api", "claude", "codex"]);
  // MUNINN_WRITER overrides the saved setting, as it always has.
  saveSettings({ writer: "none" });
  expect(pickRunner()?.order).toEqual(["api", "claude", "codex"]);
  vi.stubEnv("MUNINN_WRITER", "");
  expect(pickRunner()).toBeNull();
  saveSettings({ writer: "", writers: ["codex", "claude"] });
  vi.stubEnv("MUNINN_WRITER", "claude");
  expect(pickRunner()?.order).toEqual(["claude", "codex"]);
  vi.stubEnv("MUNINN_WRITER", "none");
  expect(pickRunner()).toBeNull();
});
it("retries the same prompt once, bills Codex, skips Claude until retry, and lists both pauses", async () => {
  clients();
  const r = pickRunner()!;
  expect(r.run("one")).toBe("one");
  expect(readFileSync(join(home(), "claude"), "utf8")).toBe("one");
  expect(r.name).toBe("codex");
  expect(aiOut()).toBeNull();
  expect(pickWriter()?.name).toBe("codex");
  expect(writersWords()).toMatch(/Claude's login has expired.*writing via Codex.*claude auth login/);
  const execute = vi.fn();
  await saveUsage({ execute }, r, "test");
  expect(execute.mock.calls[0]![0].args[3]).toBe("codex");
  expect(await r.runAsync!("two")).toBe("two");
  expect(readFileSync(join(home(), "calls"), "utf8")).toBe("claude\ncodex\ncodex\n");
  noteOut("codex", "out of credits");
  await expect(r.runAsync!("three")).rejects.toMatchObject({ name: "AiUnavailable", records: [{ provider: "claude" }, { provider: "codex" }] });
  expect(writersWords()).toMatch(/Claude's login.*the Codex account is out of usage/);
  expect(pickWriter()).toBeNull();
});
it("reads an old pause, keeps the start of an expired login, and expires each limit separately", () => {
  clients();
  const o = noteOut("claude", "not logged in")!;
  const file = join(home(), "ai-out.json");
  writeFileSync(file, JSON.stringify(o));
  expect(pickRunner()?.name).toBe("codex");
  writeFileSync(file, JSON.stringify({ ...o, until: new Date(0), at: "original" }));
  expect(pickRunner()?.name).toBe("claude");
  expect(noteOut("claude", "not logged in")?.at).toBe("original");
  noteOut("codex", "usage limit reached|1000000000");
  expect(Object.keys(pausedWriters())).toEqual(["claude"]);
  expect(Object.keys(JSON.parse(readFileSync(file, "utf8")).writers)).toEqual(["claude"]);
});

it("does not try another writer when the first crashes or returns bad JSON", async () => {
  clients();
  const dir = tmp();
  const file = join(dir, "claude");
  vi.stubEnv("PATH", dir + ":" + process.env.PATH);
  writeFileSync(file, '#!/bin/sh\n[ "$1" = --version ] && exit 0\ncat >/dev/null\necho broken\n', { mode: 0o755 });
  const r = pickRunner()!;
  expect(() => r.run("hi")).toThrow(SyntaxError);
  writeFileSync(file, '#!/bin/sh\ncat >/dev/null\necho "401" >&2\nkill -TERM $$\n');
  await expect(r.runAsync!("hi")).rejects.toThrow(/stopped/);
  expect(pausedWriters()).toEqual({});
  expect(existsSync(join(home(), "calls"))).toBe(false);
});
