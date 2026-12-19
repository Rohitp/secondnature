import { reviewAdded, uncheckedLessons } from "../store/agent-lessons.js";
import { records } from "../store/records.js";
import type { Handler } from "./server.js";

export const routes: Record<string, Handler> = {
  "GET /api/records": (db, q) => {
    const repo = q.get("repo");
    if (!repo) throw new Error("Choose a repo.");
    return records(db, repo, q.get("branch") || null);
  },
  "GET /api/lessons/added": (db, q) => uncheckedLessons(db, q.get("repo") || null),
  "POST /api/lessons/:id/check": (db, q) => reviewAdded(db, q.get("id")!, "check"),
  "POST /api/lessons/:id/remove": (db, q) => reviewAdded(db, q.get("id")!, "remove"),
  "POST /api/lessons/:id/edit": (db, q, body) => reviewAdded(db, q.get("id")!, "edit", body.text),
};
