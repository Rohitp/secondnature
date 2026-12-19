import { Worker } from "node:worker_threads";
import type { Client } from "@libsql/client";
import { reportData } from "../commands/report.js";
import { judgeLessons, type Proof } from "../learn/proof.js";
import type { Handler } from "./server.js";

function logReader() {
  const worker = import.meta.url.endsWith(".ts")
    ? new Worker(`require("tsx/cjs"); import("tsx/esm/api").then(m => m.tsImport("./log-report.ts", ${JSON.stringify(import.meta.url)}))`, { eval: true })
    : new Worker(new URL("./log-report.js", import.meta.url), { execArgv: [] });
  let next = 0;
  const pending = new Map<number, { resolve: (value: unknown) => void; reject: (e: Error) => void }>();
  const idle = setTimeout(() => stop(), 120_000).unref();
  function stop(error = new Error("Reading sessions stopped.")) {
    clearTimeout(idle);
    for (const task of pending.values()) task.reject(error);
    pending.clear();
    void worker.terminate();
    if (reader?.stop === stop) reader = undefined;
  }
  worker.on("error", stop);
  worker.on("exit", () => { if (pending.size) stop(); });
  worker.on("message", ({ id, value, error }) => {
    const task = pending.get(id);
    if (error) task?.reject(new Error(error)); else task?.resolve(value);
    pending.delete(id);
    idle.refresh();
    if (!pending.size) worker.unref();
  });
  const ask = (message: object) => new Promise<unknown>((resolve, reject) => {
    worker.ref();
    pending.set(++next, { resolve, reject });
    worker.postMessage({ id: next, ...message });
  });
  return { stop, read: (repo: string | null, days?: number) => ask({ repo, days }),
    starts: () => ask({ starts: true }) as Promise<{ repo: string | null; start: string }[]> };
}
let reader: ReturnType<typeof logReader> | undefined;
export const insights = (repo: string | null, days: number) => (reader ??= logReader()).read(repo, days);

export async function savedProof(db: Client, repo: string | null): Promise<Proof> {
  const trims = await db.execute({ sql: "SELECT 1 FROM proposals WHERE kind='trim' AND status='applied' AND (? IS NULL OR repo_id=?) LIMIT 1", args: [repo, repo] });
  if (trims.rows.length) return (reader ??= logReader()).read(repo) as Promise<Proof>;
  // Reading every session log is the slow part, so keep just when each session started (and its repo) and
  // read the logs again only after a scan. Lesson changes then judge again in well under a second.
  starts ??= (reader ??= logReader()).starts();
  const all = await starts.catch((e) => { starts = undefined; throw e; });
  return judgeLessons(db, repo, await reportData(db, repo, []), all.filter((s) => !repo || s.repo === repo).map((s) => s.start));
}
let starts: Promise<{ repo: string | null; start: string }[]> | undefined;

type Entry = { compute: () => Promise<unknown>; result?: Promise<unknown>; next?: Promise<unknown>; at: number };
const caches = new WeakMap<Client, { stamp: string; revision: string; entries: Map<string, Entry> }>();
/** Work the report out again. With keep, the last result is still given out until the new one is ready. */
function refresh(entry: Entry, keep = false) {
  const next = entry.next = entry.compute();
  if (!keep || !entry.result) entry.result = next;
  next.then(() => { if (entry.next === next) { entry.result = next; entry.next = undefined; entry.at = Date.now(); } },
    () => { if (entry.next === next) { entry.next = undefined; if (entry.result === next) entry.result = undefined; } });
  return entry.result;
}
export async function checkScan(db: Client, force = false) {
  const { rows } = await db.execute("SELECT key,value FROM meta WHERE key IN ('last_learn','lesson_revision')");
  const read = (key: string) => String(rows.find(r => r.key === key)?.value ?? "");
  const stamp = read("last_learn"), revision = read("lesson_revision");
  const cache = caches.get(db);
  if (!cache) caches.set(db, { stamp, revision, entries: new Map() });
  else if (force || cache.stamp !== stamp || cache.revision !== revision) {
    // A finished scan only adds sessions, so keep showing the last result while the logs are read again (about 15 s).
    // A lesson change must not show the old verdict, and judging again with the sessions already read is quick.
    const scanOnly = !force && cache.revision === revision;
    if (cache.stamp !== stamp) { reader?.stop(); starts = undefined; }
    cache.stamp = stamp;
    cache.revision = revision;
    for (const entry of cache.entries.values()) refresh(entry, scanOnly);
  }
}
export function cachedReport(name: string, handler: Handler): Handler {
  return async (db, q) => {
    await checkScan(db);
    const entries = caches.get(db)!.entries;
    const key = JSON.stringify([name, q.get("repo") || null, q.get("days")]);
    let entry = entries.get(key);
    if (!entry) {
      if (entries.size >= 12) entries.delete(entries.keys().next().value!);
      const args = new URLSearchParams(q);
      entry = { compute: () => handler(db, args, {}), at: 0 };
      entries.set(key, entry);
    }
    if (!entry.result) return refresh(entry);
    if (Date.now() - entry.at > 300_000 && !entry.next) refresh(entry, true);
    return entry.result;
  };
}
