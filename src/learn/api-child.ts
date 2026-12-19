import { readFileSync } from "node:fs";
import { callApi } from "./api.js";

try {
  const reply = await callApi(JSON.parse(readFileSync(0, "utf8")), process.env.MUNINN_CHILD_KEY);
  process.stdout.write(JSON.stringify(reply));
} catch {
  process.stdout.write(JSON.stringify({ error: { kind: "error", message: "The API writer couldn't finish the request." } }));
}
