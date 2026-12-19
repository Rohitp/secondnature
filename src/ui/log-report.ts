// Only detailed spending and output trims need raw events. Keep the synchronous
// transcript readers off the HTTP thread and share one read between reports.
import { parentPort } from "node:worker_threads";
import { openDb } from "../store/db.js";
import { scanLogs } from "../logs/discover.js";
import { insightsData, insightsText } from "../commands/insights.js";
import { proofData, sessionStarts } from "../learn/proof.js";

const db = await openDb({ migrate: false });
const sessions = scanLogs().sessions;
parentPort!.on("message", async ({ id, repo, days, starts }) => {
  try {
    const value = starts ? sessionStarts(sessions) : days == null ? await proofData(db, repo, sessions)
      : { text: insightsText(await insightsData(db, repo, days, sessions)) };
    parentPort!.postMessage({ id, value });
  } catch (e) {
    parentPort!.postMessage({ id, error: String(e) });
  }
});
