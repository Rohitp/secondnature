import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { settings } from "../config.js";
import { costOf } from "../workflow/prices.js";
import { currentProvider, keyFor, providers, redactKeys, type Provider } from "./keys.js";
import type { Job, Usage } from "./writer.js";

export const SYSTEM = "You follow the instructions in the user's message exactly and reply only in the format it asks for.";
export function anthropicModel(job: Job) {
  const cfg = settings(), name = job === "background" ? cfg.backgroundModel : cfg.judgeModel;
  return name.startsWith("claude-") ? name : `claude-${name === "haiku" || name === "sonnet" ? name : "opus"}-5-5`;
}
type Request = { provider: Provider; job: Job; model: string; prompt: string; test: boolean };
export type ApiError = { kind: "auth" | "usage" | "rate" | "error"; message: string; until?: number };
export type Reply = { text: string; usage: Usage } | { error: ApiError };
export function request(job: Job, prompt: string, test = false): Request {
  const provider = currentProvider();
  const model = settings().apiModel || (provider === "anthropic" ? anthropicModel(job) : "");
  return { provider, job, model, prompt: redactKeys(prompt), test };
}
function failure(text: string, kind: ApiError["kind"] = "error", retry?: string | null): Reply {
  const message = text.slice(0, 300);
  const until = retry && /^\d+(\.\d+)?$/.test(retry) ? Date.now() + Number(retry) * 1000 : Date.parse(retry ?? "");
  return { error: { kind, message, ...(kind === "rate" && until > Date.now() && Number.isFinite(new Date(until).getTime()) ? { until } : {}) } };
}
export async function callApi(r: Request, apiKey = keyFor(r.provider)): Promise<Reply> {
  const { provider, job, model, prompt, test } = r;
  if (!apiKey) return failure(`No API key is set for ${providers[provider]}. Run \`muninn key set ${provider}\`.`);
  if (!model) return failure("Choose a model in Settings or run `muninn key model <name>`.");
  // The key may have been replaced or removed while this request was in flight.
  const clean = (text: string) => redactKeys(text.replaceAll(apiKey, "[key]"));
  const failed = (e: unknown, kind?: ApiError["kind"], retry?: string | null) =>
    failure(clean(e instanceof Error ? e.message : String(e)), kind, retry);
  const usage: Usage = { provider: "api:" + provider, model, job, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, costUsd: null };
  if (provider === "anthropic") {
    const { default: Anthropic } = await import("@anthropic-ai/sdk");
    try {
      const client = new Anthropic({ apiKey, maxRetries: 2, logLevel: "off" });
      const options = { model, max_tokens: test ? 16 : 16000, system: SYSTEM, messages: [{ role: "user" as const, content: prompt }],
        ...(job === "background" ? { output_config: { effort: "low" as const } } : {}) };
      const response = /^claude-(opus|sonnet)-5-5$/.test(model)
        ? await client.beta.messages.create({ ...options, betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" })
        : await client.messages.create(options);
      if (response.stop_reason === "refusal") return failed("Anthropic declined this request.");
      const u = response.usage;
      usage.model = clean(response.model);
      usage.input = u.input_tokens; usage.output = u.output_tokens;
      usage.cacheRead = u.cache_read_input_tokens ?? 0; usage.cacheWrite = u.cache_creation_input_tokens ?? 0;
      usage.costUsd = costOf(usage.model, { ...usage, input: usage.input + usage.cacheWrite });
      return { text: clean(response.content.map(b => b.type === "text" ? b.text : "").join("")), usage };
    } catch (e) {
      if (e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError) return failed(e, "auth");
      if (e instanceof Anthropic.RateLimitError) return failed(e, "rate", e.headers?.get("retry-after"));
      if (e instanceof Anthropic.APIError && (e.status === 400 || e.status === 402) && /credit[_ ]balance|billing/i.test(JSON.stringify(e.error))) return failed(e, "usage");
      return failed(e);
    }
  }
  const { default: OpenAI } = await import("openai");
  try {
    const client = new OpenAI({ apiKey, logLevel: "off", ...(provider === "openrouter" ? { baseURL: "https://openrouter.ai/api/v1" } : {}) });
    const response = await client.chat.completions.create({ model, ...(test ? { max_completion_tokens: 16 } : {}), messages: [{ role: "system", content: SYSTEM }, { role: "user", content: prompt }] });
    const u = response.usage;
    usage.model = clean(response.model || model);
    usage.input = u?.prompt_tokens ?? 0; usage.output = u?.completion_tokens ?? 0;
    usage.costUsd = u && "cost" in u && typeof u.cost === "number" ? u.cost : costOf(usage.model, usage);
    return { text: clean(response.choices[0]?.message.content ?? ""), usage };
  } catch (e) {
    if (e instanceof OpenAI.AuthenticationError || e instanceof OpenAI.PermissionDeniedError) return failed(e, "auth");
    if (e instanceof OpenAI.RateLimitError) return failed(e, e.code === "insufficient_quota" ? "usage" : "rate", e.headers?.get("retry-after"));
    return failed(e);
  }
}
export function callApiSync(r: Request): Reply {
  const child = fileURLToPath(new URL("../../dist/learn/api-child.js", import.meta.url));
  try {
    return JSON.parse(execFileSync(process.execPath, [child], { input: JSON.stringify(r), encoding: "utf8", timeout: 180_000,
      env: { ...process.env, MUNINN_CHILD_KEY: keyFor(r.provider) }, maxBuffer: 1 << 24, stdio: "pipe" }));
  } catch { throw new Error("The LLM using the API key stopped before it could reply."); }
}
