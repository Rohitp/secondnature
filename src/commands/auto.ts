import { spawn } from "node:child_process";
import { closeSync, existsSync, globSync, openSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ensureHome, isPaused, logRoots, settings } from "../config.js";

const stampFile = () => join(ensureHome(), "last-auto.json");
const lockFile = () => join(ensureHome(), "auto.lock");

function sessionLogs() {
  const r = logRoots();
  const files = (cwd: string, pattern: string) => globSync(pattern, { cwd }).map(file => join(cwd, file));
  return [
    ...files(r.claude, "*/*.jsonl"),
    ...files(r.codex, "**/rollout-*.jsonl"),
    ...files(r.cursor, "*/agent-transcripts/**/*.jsonl"),
    ...files(r.antigravity, "{antigravity,antigravity-ide,antigravity-cli}/brain/*/.system_generated/logs/transcript.jsonl"),
  ];
}

export const countLogs = () => sessionLogs().length;

export function logChangesSince(at: number) {
  let changed = 0, newest = at;
  for (const file of sessionLogs()) {
    // Tools may delete an old log between discovery and stat.
    const stat = statSync(file, { throwIfNoEntry: false });
    if (!stat?.isFile() || stat.mtimeMs <= at) continue;
    changed++;
    newest = Math.max(newest, stat.mtimeMs);
  }
  return { changed, newest };
}

export function scanStalled() {
  if (!existsSync(stampFile())) return null;
  const { at } = JSON.parse(readFileSync(stampFile(), "utf8"));
  const { changed, newest } = logChangesSince(at);
  return newest - at > 6 * 3_600_000 ? { since: new Date(at).toISOString(), changed } : null;
}

/** Scan after enough sessions change, or when the daily fallback is due. */
export function scanDue(now = Date.now()): boolean {
  const cfg = settings();
  if (!cfg.autoLearn || isPaused() || process.env.MUNINN_INTERNAL) return false;
  if (!existsSync(stampFile())) return true;
  const { at } = JSON.parse(readFileSync(stampFile(), "utf8"));
  return now - at >= cfg.autoMinHours * 3_600_000 || logChangesSince(at).changed >= cfg.autoMinNewSessions;
}
/** Whether a long, still-running session should start a scan: lessons shouldn't wait for a session that may last days. */
export function longScanDue(transcriptBytes: number, now = Date.now()): boolean {
  const cfg = settings();
  if (!cfg.autoLearn || isPaused() || process.env.MUNINN_INTERNAL || transcriptBytes < cfg.longSessionBytes) return false;
  if (!existsSync(stampFile())) return true;
  const { at } = JSON.parse(readFileSync(stampFile(), "utf8"));
  return now - at >= cfg.autoLongSessionHours * 3_600_000;
}
export function takeLock(now = Date.now()): boolean {
  const f = lockFile();
  if (existsSync(f) && now - statSync(f).mtimeMs < 3_600_000) return false;
  rmSync(f, { force: true });
  try { closeSync(openSync(f, "wx")); return true; } catch { return false; }
}
export const releaseLock = () => rmSync(lockFile(), { force: true });
export const stamp = (now = Date.now()) => writeFileSync(stampFile(), JSON.stringify({ at: now, logs: countLogs() }));

/**
 * Starts a scan in a separate process and returns at once. Called from the SessionEnd hook (only when one is due),
 * and from the page's "Check now" (force: right away).
 */
export function startAutoScan(opts: { force?: boolean } = {}): boolean {
  if (!opts.force && !scanDue()) return false;
  if (scanRunning()) return false;
  const cli = join(dirname(fileURLToPath(import.meta.url)), "..", "cli.js");
  const child = spawn(process.execPath, [cli, "learn", "--auto", "--all-repos", ...(opts.force ? ["--force"] : [])], { detached: true, stdio: "ignore", env: { ...process.env, MUNINN_INTERNAL: "" } });
  child.unref();
  return true;
}
/** Whether a scan is running now: its lock is held and recent. */
export const scanRunning = (now = Date.now()) => existsSync(lockFile()) && now - statSync(lockFile()).mtimeMs < 3_600_000;

/** Called from the SessionEnd hook: writes a handoff for that session in a separate process. */
export function startHandoff(transcript: string, client: string) {
  if (isPaused() || process.env.MUNINN_INTERNAL) return;
  const cli = join(dirname(fileURLToPath(import.meta.url)), "..", "cli.js");
  const child = spawn(process.execPath, [cli, "handoff", "--transcript", transcript, "--client", client], { detached: true, stdio: "ignore", env: { ...process.env, MUNINN_INTERNAL: "" } });
  child.unref();
}

/** Called from the Stop and PreCompact hooks: updates the branch's plan from the new part of the session, in a separate process. */
export function startCheckpoint(transcript: string, client: string) {
  if (isPaused() || process.env.MUNINN_INTERNAL) return;
  const cli = join(dirname(fileURLToPath(import.meta.url)), "..", "cli.js");
  const child = spawn(process.execPath, [cli, "checkpoint", "--transcript", transcript, "--client", client], { detached: true, stdio: "ignore", env: { ...process.env, MUNINN_INTERNAL: "" } });
  child.unref();
}

/** Called when an agent says with plan_note that a step is done: folds the notes into the plan, in a separate process. */
export function startNotesFold(repo: string, branch: string) {
  if (isPaused() || process.env.MUNINN_INTERNAL) return;
  const cli = join(dirname(fileURLToPath(import.meta.url)), "..", "cli.js");
  const child = spawn(process.execPath, [cli, "plan", "notes", "--repo", repo, "--branch", branch], { detached: true, stdio: "ignore", env: { ...process.env, MUNINN_INTERNAL: "" } });
  child.unref();
}
