import { stripPrivate } from "../logs/types.js";
import { redact } from "../privacy/redact.js";

export const verbs: Record<string, string> = {
  search_history: "searched past sessions", recall: "searched past sessions", ask: "looked up past work",
  list_lessons: "looked up lessons", get_related: "looked up related work", related: "looked up related work",
  open_results: "opened search matches", get_runs: "looked up earlier runs", list_repos: "checked which repos muninn reads",
  get_week: "read the weekly report", get_plan: "read the branch plan", where_left_off: "read where the last session left off",
  plan_note: "posted a progress note", record_decision: "recorded a decision", record: "recorded a note", suggest_lesson: "suggested a lesson",
  review_lesson: "reviewed a lesson", add_lesson: "added a lesson", check_answers: "checked for an answer",
  claim_task: "asked to claim a task", task_note: "posted a task note", finish_task: "reported a task finished", release_task: "asked to release a task",
};
const internal = new RegExp(String.raw`\b(?:local-agent-mode-[\w-]+|mcp__[\w-]+|agent_queries|plan_notes|task_notes|${Object.keys(verbs).filter(k => k.includes("_")).join("|")})\b`, "gi");
export const plain = (s: string) => redact(stripPrivate(s)).replace(internal, "muninn");
export const roleName = (s?: string | null) => !s || s === "main" || plain(s) === "muninn" ? "agent" : plain(s);

// A plan author supplied a role explicitly. A capital letter doesn't make it a session title.
export function noteRole(who: string) {
  const name = roleName(who).trim().replace(/^agent:\s*/i, "").toLowerCase().replace(/^the (.+) agent$/, "$1");
  return name.split(/\s+/).length > 3 && !name.endsWith(" agent") ? "the " + name + " agent" : name;
}
