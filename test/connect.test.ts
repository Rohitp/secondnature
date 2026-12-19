import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import { connectEverything, disconnectedFile, markDisconnected } from "../src/commands/connect.js";
import { claudeSettingsFile, codexStartupState, installed, installFor } from "../src/commands/install.js";
import { useHome } from "./helpers.js";

beforeEach(() => { useHome(); process.env.MUNINN_LAUNCH_AGENTS_SKIP = "1"; });

describe("connecting every tool", () => {
  it("puts back a hook that dropped off, quietly, during automatic scans", async () => {
    await connectEverything({ quiet: true });
    expect(installed()).toContain("SessionStart");
    const cfg = JSON.parse(readFileSync(claudeSettingsFile(), "utf8")); delete cfg.hooks.SessionStart; writeFileSync(claudeSettingsFile(), JSON.stringify(cfg));
    expect(installed()).not.toContain("SessionStart");
    await connectEverything({ quiet: true });
    expect(installed()).toContain("SessionStart");
  });
  it("repairs a Codex hook pointing at Claude Code once and leaves other hooks alone", () => {
    const file = process.env.MUNINN_CODEX_HOOKS!;
    const other = { type: "command", command: "my-startup-script", timeout: 4 };
    const wrong = { type: "command", command: '"/node" "/old/dist/cli.js" hook --client claude-code', timeout: 5 };
    writeFileSync(file, JSON.stringify({ hooks: { SessionStart: [{ hooks: [other, wrong] }] } }));
    expect(codexStartupState()).toBe("repair");
    expect(installFor("codex", ["SessionStart"])).toEqual(["SessionStart"]);
    expect(codexStartupState()).toBe("configured");
    const repaired = readFileSync(file, "utf8");
    expect(JSON.parse(repaired).hooks.SessionStart[0].hooks).toEqual([
      other, { ...wrong, command: wrong.command.replace("claude-code", "codex") },
    ]);
    expect(installFor("codex", ["SessionStart"])).toEqual([]);
    expect(readFileSync(file, "utf8")).toBe(repaired);
  });
  it("never puts muninn back after you took it out, until you connect it yourself", async () => {
    markDisconnected();
    expect(await connectEverything({ quiet: true })).toEqual([]);
    expect(existsSync(claudeSettingsFile()) ? installed() : []).toEqual([]);
    const steps = await connectEverything();
    expect(existsSync(disconnectedFile())).toBe(false);
    expect(steps.find((s) => s.what.startsWith("Hooks"))?.result).toBe("done");
  });
});
