import { expect, it } from "vitest";
import { agentName } from "../src/actor.js";

it("names agents by role, by app when the role is unknown, and never as a person", () => {
  expect(agentName("reviewer")).toBe("the review agent");
  expect(agentName("main", "codex")).toBe("a Codex agent");
  expect(agentName(null, "claude-code")).toBe("a Claude Code agent");
  // A session's title isn't a role: keep it, but say which app's agent it is.
  expect(agentName("muninn on Personal links app", "claude-code")).toBe("a Claude Code agent (muninn on Personal links app)");
  expect(agentName("Fix the login page")).toBe("an agent (Fix the login page)");
});
