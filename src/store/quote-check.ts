import { globSync } from "node:fs";
import { join } from "node:path";
import { logRoots } from "../config.js";
import { readAny } from "../logs/discover.js";

const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const find = (pattern: string, cwd: string) => { try { return globSync(pattern, { cwd }).map((f) => join(cwd, f)); } catch { return []; } };

/**
 * Whether the engineer typed these words in this session, from the session's own log (Claude Code or Codex).
 * An agent can claim any quote; only one found here lets its lesson skip review. Null when the log can't be found.
 */
export function quoteTyped(session: string | null, quote: string): boolean | null {
  if (!session || !/^[\w-]+$/.test(session)) return null;
  const r = logRoots();
  const files = [...find(`*/${session}.jsonl`, r.claude), ...find(`**/rollout-*${session}.jsonl`, r.codex)];
  if (!files.length) return null;
  const want = norm(quote);
  if (want.length < 4) return false;
  return files.some((f) => {
    try { return readAny(f).events.some((e) => e.k === "typed" && norm(e.text).includes(want)); } catch { return false; }
  });
}
