import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { promisify } from "node:util";

const run = promisify(execFile);
const pending: (() => void)[] = [];
let slots = 8;

// Share the limit across repos and simultaneous page requests. Don't refresh the index or fetch missing objects.
async function git(cwd: string, ...args: string[]) {
  if (slots) slots--;
  else await new Promise<void>(resume => pending.push(resume));
  try {
    return (await run("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", ...args], {
      cwd, timeout: 4000, maxBuffer: 4 * 1024 * 1024, encoding: "utf8",
      env: { ...process.env, GIT_NO_LAZY_FETCH: "1", GIT_TERMINAL_PROMPT: "0" },
    })).stdout;
  } catch { return null; }
  finally {
    const next = pending.shift();
    if (next) next(); else slots++;
  }
}

export type Worktree = {
  path: string; main: boolean; branch: string | null; head: string; sha: string; checkout: string; base: string | null;
  committed: string[] | null; uncommitted: string[] | null; ahead: number | null; behind: number | null;
};

function statusFiles(output: string) {
  const entries = output.split("\0"), files = [];
  for (let i = 0; i < entries.length; i++) {
    const line = entries[i]!;
    if (!line) continue;
    files.push(line.slice(3));
    if (/[RC]/.test(line.slice(0, 2))) i++; // -z puts the old path after the destination.
  }
  return [...new Set(files)];
}

async function scan(root: string): Promise<Worktree[]> {
  if (!existsSync(root)) return [];
  const list = await git(root, "worktree", "list", "--porcelain", "-z");
  if (!list) return [];
  const entries = list.split("\0\0").map((block, i) => {
    const fields = block.split("\0");
    const read = (key: string) => fields.find(f => f.startsWith(key))?.slice(key.length);
    return { path: read("worktree ") || "", main: i === 0, branch: read("branch refs/heads/") || null,
      head: read("HEAD ")?.slice(0, 8) || "", sha: read("HEAD ") || "", bare: fields.includes("bare") };
  });
  const checkout = entries[0]!.path;
  const refsList = await git(root, "for-each-ref", "--format=%(refname) %(symref)", "refs/heads", "refs/remotes/origin");
  const primary = refsList?.match(/^refs\/remotes\/origin\/HEAD refs\/remotes\/origin\/(.+)$/m)?.[1];
  const refs = new Set(refsList?.split("\n").map(line => line.split(" ")[0]));
  const ref = [primary, "main", "master", entries[0]!.branch].filter(Boolean)
    .flatMap(b => ["refs/heads/" + b, "refs/remotes/origin/" + b]).find(r => refs.has(r));
  const base = ref?.replace(/^refs\/(heads|remotes)\//, "") ?? null;
  return Promise.all(entries.filter(e => !e.bare && e.head && existsSync(e.path)).map(async ({path, main, branch, head, sha}) => {
    const read = (...args: string[]) => git(path, ...args);
    const same = ref === "refs/heads/" + branch;
    const [status, counts, diff] = await Promise.all([
      read("status", "--porcelain", "-z", "--untracked-files=all", "--ignore-submodules=dirty"),
      // Count HEAD-only and default-only commits in a single history walk.
      same ? "0 0" : ref && read("rev-list", "--left-right", "--count", "HEAD..." + ref, "--"),
      same ? "" : ref && read("diff", "--no-ext-diff", "--no-textconv", "--name-only", "-z", ref + "...HEAD", "--"),
    ]);
    const [ahead, behind] = counts?.trim().split(/\s+/).map(Number) ?? [];
    return { path, main, branch, head, sha, checkout, base, ahead: ahead ?? null, behind: behind ?? null,
      committed: diff == null ? null : diff.split("\0").filter(Boolean),
      uncommitted: status == null ? null : statusFiles(status) };
  }));
}

const cache = new Map<string, { until: number; result: Promise<Worktree[]> }>();
export function listWorktrees(root: string) {
  const hit = cache.get(root);
  if (hit && hit.until > Date.now()) return hit.result;
  const entry = { until: Infinity, result: scan(root).catch(() => []) };
  cache.set(root, entry);
  void entry.result.finally(() => { entry.until = Date.now() + 30_000; });
  return entry.result;
}

export function removeCommand(path: string) {
  return "git worktree remove " + (/^[\w./-]+$/.test(path) ? path : "'" + path.replaceAll("'", "'\\''") + "'");
}

// Pairs often split at the same commit. Share both the split point and each
// side's file list. Failed reads can be retried when a checkout is available.
const ancestors = new Map<string, Promise<string | null>>();
const files = new Map<string, Promise<string[] | null>>();
export async function changedSince(path: string, sha: string, other: string): Promise<string[] | null> {
  const pair = [sha, other].sort().join(" ");
  if (!ancestors.has(pair)) ancestors.set(pair, git(path, "merge-base", sha, other));
  const base = (await ancestors.get(pair))?.trim();
  if (!base) { ancestors.delete(pair); return null; }
  if (base === sha) return [];
  const key = base + " " + sha;
  if (!files.has(key)) files.set(key, git(path, "diff", "--no-ext-diff", "--no-textconv", "--name-only", "-z", base + ".." + sha, "--")
    .then(diff => diff == null ? null : diff.split("\0").filter(Boolean)));
  const result = await files.get(key)!;
  if (!result) files.delete(key);
  return result;
}
