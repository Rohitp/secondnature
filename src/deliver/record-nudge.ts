import type { Client } from "@libsql/client";
import { execFileSync } from "node:child_process";
import { closeSync, existsSync, fstatSync, openSync, readSync } from "node:fs";

/**
 * Agents rarely record what they decide unless told the exact moment to. These lines name the moments, the same way
 * plan_note's do. They go in muninn's connect instructions and in what a subagent is told when it starts, since
 * subagents and workflow agents never see the connect instructions.
 */
export const RECORD_LINES = [
  "You chose between two approaches, or the engineer corrected you: record_decision (one sentence: what and why).",
  "The engineer stated a rule (\"always…\", \"never…\", \"from now on…\"): add_lesson with their exact words.",
];

/** What an agent is told once, when it finishes work and nothing was recorded. */
export const END_NUDGE = "muninn: Did this session decide anything later agents need? If so, record_decision (one sentence: what and why). If not, carry on.";

/** Tool calls that count as recording something for later agents ("record" is the old name of record_decision). */
export const RECORDING_TOOLS = ["record_decision", "record", "add_lesson", "suggest_lesson"];

/**
 * Whether the engineer's message looks like a rule or a correction: "never use default exports", "no, use a temp dir",
 * "let's go with Intl instead". Short replies only: a pasted log or long brief mentions "always" without meaning a rule.
 */
export function soundsLikeRuleOrCorrection(prompt: string): boolean {
  const t = prompt.trim();
  if (t.length < 8 || t.length > 1000) return false;
  return /^(no|nope|wrong|not that|actually|wait)\b/i.test(t)
    || /\b(don['’]?t|do not|never|always|from now on|going forward|stop|that['’]?s (wrong|not right)|you should|should(n['’]?t| not)|must|required|instead|prefer|rather than|let['’]?s (go with|use|stick)|go with|we decided|use \S+ not)\b/i.test(t);
}

/**
 * True when the agent changed files: its log shows an edit tool call (Claude Code's Edit or Write, Codex's
 * apply_patch), or the repo has uncommitted changes, or a commit made since the session started. A session that only
 * answered questions has nothing to record.
 */
export function changedFiles(transcript: string | null | undefined, cwd?: string | null, since?: string | null): boolean {
  if (transcript && existsSync(transcript)) {
    const fd = openSync(transcript, "r");
    try {
      const size = fstatSync(fd).size, len = Math.min(size, 2_000_000);
      const buf = Buffer.alloc(len);
      readSync(fd, buf, 0, len, size - len);
      if (/"name"\s*:\s*"(Edit|MultiEdit|Write|NotebookEdit|apply_patch)"|tools\.apply_patch\(/.test(buf.toString("utf8"))) return true;
    } finally { closeSync(fd); }
  }
  if (!cwd) return false;
  const git = (...args: string[]) => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", timeout: 300, stdio: ["ignore", "pipe", "ignore"] }).trim();
  try {
    if (git("status", "--porcelain")) return true;
    return !!since && Number(git("log", "-1", "--format=%ct")) * 1000 >= Date.parse(since);
  } catch { return false; }
}

/**
 * The end-of-work reminder for a Stop or SubagentStop hook: at most once per agent per session, only when the agent
 * changed files and nothing was recorded in the session. Never blocks: it is extra context, and the agent may
 * simply carry on. Returns the line to add, or null.
 */
export async function endNudge(db: Client, input: { session_id?: string; cwd?: unknown; agent_id?: unknown; transcript_path?: string | null; agent_transcript_path?: unknown }): Promise<string | null> {
  const session = input.session_id;
  if (!session) return null;
  const agent = typeof input.agent_id === "string" && input.agent_id ? input.agent_id : "main";
  const key = `end-nudge:${session}:${agent}`;
  if ((await db.execute({ sql: "SELECT 1 FROM meta WHERE key=?", args: [key] })).rows.length) return null;
  const recorded = (await db.execute({ sql: `SELECT 1 FROM agent_queries WHERE session=? AND surface IN (${RECORDING_TOOLS.map(() => "?").join(",")}) LIMIT 1`, args: [session, ...RECORDING_TOOLS] })).rows.length
    || (await db.execute({ sql: "SELECT 1 FROM records WHERE session=? LIMIT 1", args: [session] })).rows.length;
  if (recorded) return null;
  const log = typeof input.agent_transcript_path === "string" ? input.agent_transcript_path : input.transcript_path;
  const started = String((await db.execute({ sql: "SELECT min(ts) t FROM deliveries WHERE session=?", args: [session] })).rows[0]?.t ?? "") || null;
  if (!changedFiles(log, typeof input.cwd === "string" ? input.cwd : null, started)) return null;
  // Claimed before it is sent, so two hooks finishing at once can't both send it.
  const claimed = await db.execute({ sql: "INSERT OR IGNORE INTO meta (key,value) VALUES (?,?)", args: [key, new Date().toISOString()] });
  return claimed.rowsAffected ? END_NUDGE : null;
}
