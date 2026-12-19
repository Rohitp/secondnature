import { agentName } from "../actor.js";
import type { Client } from "@libsql/client";
import { randomUUID } from "node:crypto";
import { z } from "zod";

export const kinds = ["decision", "correction", "incident", "question", "answer"] as const;
const words = z.string().trim().min(1);
const recordInput = z.object({
  kind: z.enum(kinds), text: words.max(1000), why: words.max(1000), quote: words.optional(),
  who: words.max(60), roles: z.array(words.toLowerCase()).optional(),
  scope: z.enum(["branch", "repo"]).default("branch"),
});

export async function record(db: Client, repo: string, branch: string, input: unknown, tool: string, session: string | null) {
  const { scope } = await insertRecord(db, repo, branch, input, tool, session);
  return scope === "repo" ? "Recorded for every branch in this repo." : `Recorded on ${branch}.`;
}

export async function insertRecord(db: Pick<Client, "execute">, repo: string, branch: string, input: unknown, tool: string, session: string | null) {
  const r = recordInput.parse(input);
  const id = randomUUID();
  await db.execute({ sql: `INSERT INTO records
    (id,repo_id,branch,kind,text,why,quote,who,tool,session,applies_to_roles,scope,created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`, args: [id, repo, branch, r.kind, r.text, r.why, r.quote ?? null, r.who,
    tool, session, r.roles?.length ? JSON.stringify(r.roles) : null, r.scope, new Date().toISOString()] });
  return { id, scope: r.scope };
}

export async function records(db: Client, repo: string, branch: string | null, start?: { role: string | null }) {
  const since = new Date(Date.now() - (start ? 3 : 7) * 86400000).toISOString();
  const rows = (await db.execute({ sql: `SELECT * FROM records WHERE repo_id=? AND removed_at IS NULL
    AND (scope='repo' OR branch=? OR ? IS NULL) AND created_at>=?
    ${start ? "AND kind IN ('decision','correction','incident')" : ""}
    ORDER BY created_at DESC,rowid DESC`, args: [repo, branch, branch, since] })).rows;
  const result = rows.map(r => ({
    ...r, text: String(r.text), why: String(r.why), created_at: String(r.created_at), who: String(r.who), kind: String(r.kind),
    applies_to_roles: r.applies_to_roles ? JSON.parse(String(r.applies_to_roles)) as string[] : null,
  }));
  return start ? result.filter(r => !start.role || !r.applies_to_roles || r.applies_to_roles.includes(start.role.toLowerCase())).slice(0, 7) : result;
}

export async function decisions(db: Client, repo: string, branch: string, start?: { role: string | null }) {
  const rows = await records(db, repo, branch, start);
  if (!rows.length) return "";
  return ["Decisions on this branch", ...rows.map(r => {
    const detail = `${r.text} — ${r.why}`.replace(/\s+/g, " ");
    const by = /^(you|the engineer)$/i.test(r.who) || (r.kind === "correction" && r.who === "engineer") ? "the engineer" : agentName(r.who);
    return `- ${r.created_at.slice(0, 16).replace("T", " ")} UTC · ${by.replace(/\s+/g, " ")} · ${r.kind}: ${start && detail.length > 180 ? detail.slice(0, 179) + "…" : detail}`;
  })].join("\n");
}
