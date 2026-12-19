import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ensureHome, home, settings } from "../config.js";

export const providers = { anthropic: "Anthropic", openai: "OpenAI", openrouter: "OpenRouter" };
export type Provider = keyof typeof providers;
export function provider(value: unknown): Provider {
  if (typeof value !== "string" || !Object.hasOwn(providers, value)) throw new Error("Choose anthropic, openai or openrouter.");
  return value as Provider;
}
export const currentProvider = () => provider(settings().apiProvider || "anthropic");
export const keyFile = () => join(home(), "keys.json");
export const variable = (p: Provider) => p.toUpperCase() + "_API_KEY";
function keys(): Partial<Record<Provider, string>> {
  try { return existsSync(keyFile()) ? JSON.parse(readFileSync(keyFile(), "utf8")) : {}; }
  catch { throw new Error("Couldn't read your saved API keys. Check keys.json."); }
}
export function keyFor(p: Provider) {
  return process.env[variable(p)]?.trim() || keys()[p] || "";
}
export function keyInfo(p: Provider) {
  const key = keyFor(p);
  return { set: !!key, last4: key.length > 4 ? key.slice(-4) : "", from: !key ? null : process.env[variable(p)]?.trim() ? "env" : "file" };
}
export function writeKey(p: Provider, value: string | null) {
  const saved = keys();
  if (value === null) delete saved[p];
  else {
    if (typeof value !== "string" || !value.trim() || /\s/.test(value.trim())) throw new Error("Enter the key without spaces.");
    saved[p] = value.trim();
  }
  ensureHome();
  writeFileSync(keyFile(), JSON.stringify(saved), { mode: 0o600 });
  chmodSync(keyFile(), 0o600);
}
export function redactKeys(text: string) {
  const values = [...Object.values(keys()), ...Object.keys(providers).map(p => process.env[variable(provider(p))]?.trim())];
  for (const key of values.sort((a,b) => (b?.length ?? 0) - (a?.length ?? 0))) if (key) text = text.replaceAll(key, "[key]");
  return text.replace(/\bsk-[\w.-]+/g, "[key]");
}
export function modelName(value: unknown) {
  if (typeof value !== "string" || /\s/.test(value.trim()) || value.trim().length > 100 || redactKeys(value) !== value)
    throw new Error("Choose a model name with at most 100 characters and no spaces.");
  return value.trim();
}
