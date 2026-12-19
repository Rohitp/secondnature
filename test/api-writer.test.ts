import { spawnSync } from "node:child_process";
import { chmodSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { home, saveSettings } from "../src/config.js";
import { anthropicModel } from "../src/learn/api.js";
import { keyFile, keyFor, writeKey } from "../src/learn/keys.js";
import { aiOut, pausedWriters, pickRunner, writerState, writersWords } from "../src/learn/writer.js";
import { testKey } from "../src/commands/key.js";
import { openDb } from "../src/store/db.js";
import { routes } from "../src/ui/server.js";
import { useHome } from "./helpers.js";

const mock = vi.hoisted(() => {
  class APIError extends Error {}
  class AuthenticationError extends APIError {}
  class PermissionDeniedError extends APIError {}
  class RateLimitError extends APIError {}
  return { classes: { APIError, AuthenticationError, PermissionDeniedError, RateLimitError },
    beta: vi.fn(), plain: vi.fn(), chat: vi.fn(), init: vi.fn() };
});
vi.mock("@anthropic-ai/sdk", () => ({ default: Object.assign(class {
  constructor(opts: unknown) { mock.init(opts); }
  beta = { messages: { create: mock.beta } };
  messages = { create: mock.plain };
}, mock.classes) }));
vi.mock("openai", () => ({ default: Object.assign(class {
  constructor(opts: unknown) { mock.init(opts); }
  chat = { completions: { create: mock.chat } };
}, mock.classes) }));

const secret = "private-test-value-abcd";
beforeEach(() => {
  const dir = useHome();
  for (const name of ["claude", "codex"]) writeFileSync(join(dir, name), '#!/bin/sh\n[ "$1" = --version ] && exit 0\ncat >/dev/null\necho \'{"result":"backup"}\'\n', { mode: 0o755 });
  vi.stubEnv("PATH", dir + ":" + process.env.PATH);
  for (const k of ["MUNINN_WRITER", "ANTHROPIC_API_KEY", "OPENAI_API_KEY", "OPENROUTER_API_KEY"]) vi.stubEnv(k, undefined);
  saveSettings({ writers: ["api"] });
  vi.resetAllMocks();
});
afterEach(() => vi.unstubAllEnvs());

it("saves only private keys, prefers the environment and exposes only a masked hint to Settings", async () => {
  const db = await openDb();
  try {
    const route = (name: string, body = {}) => routes[name]!(db, new URLSearchParams(), body);
    writeFileSync(keyFile(), "{}");
    chmodSync(keyFile(), 0o644);
    expect(await route("POST /api/key", { provider: "anthropic", key: secret })).toEqual({ ok: true });
    expect(statSync(keyFile()).mode & 0o777).toBe(0o600);
    const data = await route("GET /api/settings");
    expect(data).toMatchObject({ key: { set: true, from: "file", last4: "abcd" } });
    expect(JSON.stringify(data)).not.toContain(secret);
    expect(readFileSync(join(home(), "config.json"), "utf8")).not.toContain(secret);
    for (const body of [{ writers: ["api","api"] }, { writers: ["bad"] }, { apiProvider: "bad" }, { apiModel: secret }, { apiModel: "a b" }, { apiModel: "x".repeat(101) }])
      await expect(route("POST /api/settings", body)).rejects.toThrow();
    vi.stubEnv("ANTHROPIC_API_KEY", "env-secret");
    expect(keyFor("anthropic")).toBe("env-secret");
    expect(await route("POST /api/key-remove", { provider: "anthropic" })).toMatchObject({ key: { from: "env" } });
  } finally { db.close(); }
});
it("never takes a key from argv or prints it, and needs no network to report a missing key", async () => {
  const cli = (args: string[], input = "") => spawnSync(process.execPath, ["dist/cli.js", "key", ...args], { encoding: "utf8", input });
  expect(await testKey()).toMatchObject({ ok: false, words: "No API key is set for Anthropic. Run `muninn key set anthropic`." });
  expect(mock.init).not.toHaveBeenCalled();
  expect(cli(["test"]).stdout).toContain("No API key");
  const bad = cli(["set", "openai", secret]);
  expect(bad.status).toBe(1);
  expect(bad.stderr + bad.stdout).not.toContain(secret);
  const saved = cli(["set", "openai"], secret);
  expect(saved.status).toBe(0);
  expect(saved.stdout + saved.stderr).not.toContain(secret);
  expect(saved.stdout).toContain("muninn key model");
  expect(keyFor("openai")).toBe(secret);
  expect(statSync(keyFile()).mode & 0o777).toBe(0o600);
});
it("maps job models, uses beta only for Opus and Sonnet 5.5 and records usage", async () => {
  writeKey("anthropic", secret);
  const response = { model: "claude-haiku-5-5", content: [{ type: "text", text: "a" }, { type: "other" }, { type: "text", text: "b" }],
    usage: { input_tokens: 10, output_tokens: 4, cache_read_input_tokens: 2, cache_creation_input_tokens: 1 } };
  mock.plain.mockResolvedValue(response);
  const runner = pickRunner()!;
  expect(await runner.runAsync!("hi")).toBe("ab");
  expect(mock.init).toHaveBeenCalledWith(expect.objectContaining({ apiKey: secret, maxRetries: 2 }));
  const opts = mock.plain.mock.calls[0]![0];
  expect(opts).toMatchObject({ model: response.model, max_tokens: 16000, output_config: { effort: "low" }, messages: [{ role: "user", content: "hi" }] });
  expect(opts).not.toHaveProperty("thinking");
  expect(runner.calls![0]).toMatchObject({ provider: "api:anthropic", model: response.model, input: 10, output: 4, cacheRead: 2, cacheWrite: 1 });
  expect(runner.calls![0]!.costUsd).toBeCloseTo(3.12e-6, 10);
  mock.beta.mockResolvedValue(response);
  for (const judgeModel of ["", "opus", "sonnet"]) {
    saveSettings({ judgeModel });
    await pickRunner("judge")!.runAsync!("hi");
    const beta = mock.beta.mock.lastCall![0];
    expect(beta).toMatchObject({ model: "claude-" + (judgeModel || "opus") + "-5-5", betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" });
    expect(beta).not.toHaveProperty("thinking");
    expect(beta).not.toHaveProperty("output_config");
  }
  saveSettings({ judgeModel: "claude-other" });
  expect(anthropicModel("judge")).toBe("claude-other");
});
it("does not retry refusal or ordinary errors, redacts secrets and falls back after authentication fails", async () => {
  writeKey("anthropic", secret);
  saveSettings({ writers: ["api", "claude"] });
  const r = pickRunner()!;
  mock.plain.mockResolvedValueOnce({ stop_reason: "refusal" }).mockRejectedValueOnce(new Error("401 " + secret + " sk-or-secret"))
    .mockRejectedValueOnce(new mock.classes.AuthenticationError(secret));
  await expect(r.runAsync!("hi")).rejects.toThrow(/declined/);
  await expect(r.runAsync!("hi")).rejects.toThrow("401 [key] [key]");
  expect(pausedWriters()).toEqual({});
  expect(await r.runAsync!("hi")).toBe("backup");
  expect(r.calls![0]?.provider).toBe("claude");
  expect(writersWords()).toMatch(/Anthropic API key was refused.*writing with Claude.*muninn key set anthropic/);
  expect(readFileSync(join(home(), "ai-out.json"), "utf8")).not.toContain(secret);
});
it.each(["openai", "openrouter"] as const)("requires a model for %s and reports the returned usage", async p => {
  writeKey(p, secret);
  saveSettings({ apiProvider: p });
  expect(pickRunner()).toBeNull();
  expect(writerState()[0]?.state).toBe("choose a model");
  expect((await testKey()).words).toMatch(/Choose a model/);
  expect(mock.init).not.toHaveBeenCalled();
  saveSettings({ apiModel: "example" });
  mock.chat.mockResolvedValueOnce({ choices: [{ message: { content: "ok" } }], usage: { prompt_tokens: 2, completion_tokens: 1, ...(p === "openrouter" ? { cost: 0.02 } : {}) } })
    .mockRejectedValueOnce(new mock.classes.AuthenticationError(secret));
  const r = pickRunner()!;
  expect(await r.runAsync!("hi")).toBe("ok");
  expect(mock.init.mock.calls[0]![0].baseURL).toBe(p === "openrouter" ? "https://openrouter.ai/api/v1" : undefined);
  expect(r.calls![0]).toMatchObject({ input: 2, output: 1, provider: "api:" + p, costUsd: p === "openrouter" ? 0.02 : null });
  await expect(r.runAsync!("hi")).rejects.toMatchObject({ name: "AiUnavailable" });
  expect(aiOut()).toMatchObject({ kind: "auth", reason: "[key]" });
});
it("uses retry-after for a rate limit", async () => {
  writeKey("anthropic", secret);
  mock.plain.mockRejectedValueOnce(Object.assign(new mock.classes.RateLimitError(), { headers: new Headers({ "retry-after": "60" }) }));
  await expect(pickRunner()!.runAsync!("hi")).rejects.toThrow(/rate-limited/);
  expect(Date.parse(aiOut()!.until) - Date.now()).toBeCloseTo(60000, -3);
});
it("runs the built synchronous child with the key only in its environment", () => {
  writeKey("openai", secret);
  saveSettings({ apiProvider: "openai", apiModel: "example" });
  const stub = join(home(), "fetch.mjs");
  writeFileSync(stub, `globalThis.fetch = async (url, opts) => {
    const key = process.env.MUNINN_CHILD_KEY;
    if (!key || process.argv.join(" ").includes(key) || opts.body.includes(key) || new Headers(opts.headers).get("authorization") !== "Bearer " + key) throw Error("Bad key handling");
    return Response.json({ model:"example", choices:[{message:{content:"child reply"}}] });
  };`);
  vi.stubEnv("NODE_OPTIONS", "--import=" + stub);
  const r = pickRunner()!;
  expect(r.run("hello")).toBe("child reply");
  expect(r.calls![0]?.provider).toBe("api:openai");
});

it("distinguishes exhausted allowances from temporary rate limits", async () => {
  writeKey("anthropic", secret);
  mock.plain.mockRejectedValueOnce(Object.assign(new mock.classes.APIError("payment"), {
    status: 400, error: { error: { message: "Your credit balance is too low" } },
  }));
  await expect(pickRunner()!.runAsync!("hi")).rejects.toThrow(/out of usage/);
  expect(aiOut()?.kind).toBe("usage");
  await routes["POST /api/ai-retry"]!(null as never, new URLSearchParams(), {});
  writeKey("openai", secret);
  saveSettings({ apiProvider: "openai", apiModel: "example" });
  mock.chat.mockRejectedValueOnce(Object.assign(new mock.classes.RateLimitError(), { code: "insufficient_quota" }));
  await expect(pickRunner()!.runAsync!("hi")).rejects.toThrow(/out of usage/);
  expect(mock.chat).toHaveBeenCalledOnce();
  expect(aiOut()?.kind).toBe("usage");
});
