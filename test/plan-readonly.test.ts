import { beforeEach, describe, expect, it } from "vitest";
import { openDb } from "../src/store/db.js";
import { ensureRepo } from "../src/store/lessons.js";
import { addItem, getPlan } from "../src/plan/plan.js";
import { useHome } from "./helpers.js";

/** Starts the page's server and returns a POST helper with its token. */
async function server() {
  const { serve } = await import("../src/ui/server.js");
  const logs: string[] = []; const orig = console.log; console.log = (m: string) => logs.push(m);
  void serve(["--port", "0", "--no-open", "--no-watch"]);
  for (let i = 0; i < 50 && !logs.length; i++) await new Promise((r) => setTimeout(r, 20));
  console.log = orig;
  const link = logs[0]!.match(/http:\/\/\S+/)![0];
  const base = link.split("/?")[0]!; const token = link.split("t=")[1]!;
  return (path: string, body: unknown) => fetch(`${base}${path}`, { method: "POST", headers: { "x-muninn-token": token, "content-type": "application/json" }, body: JSON.stringify(body) });
}

describe("the branch plan is read-only on the page", () => {
  beforeEach(useHome);
  it("refuses every engineer edit and leaves the plan as agents left it", async () => {
    const db = await openDb();
    const repo = "github.com/me/app"; await ensureRepo(db, repo, "/x");
    const step = await addItem(db, repo, "main", "open", "Write the migration");
    const post = await server();
    for (const body of [{ action: "add", kind: "open", text: "Mine" }, { action: "edit", id: step, text: "Changed" }, { action: "close", id: step }, { action: "reopen", id: step }, { action: "status", text: "Mine" }, { action: "remove", id: step }]) {
      const r = await post("/api/plan", { repo, branch: "main", ...body });
      expect(r.ok).toBe(false);
      expect(JSON.stringify(await r.json())).toContain("tell an agent");
    }
    const p = await getPlan(db, repo, "main");
    expect(p.open.map((o) => o.text)).toEqual(["Write the migration"]);
    expect(p.status).toBeFalsy();
  });
});
