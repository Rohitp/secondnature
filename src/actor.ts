// Also embedded in the page. Keep this function self-contained and return plain text.
export function agentName(role?: string | null, tool?: string | null): string {
  const name = (role || "").trim().replace(/^agent:/i, "");
  if (name.includes(", ")) return new Intl.ListFormat("en-GB").format(name.split(", ").map(r => agentName(r)));
  if (/^(a|an|the) (.* )?(sub)?agent$/i.test(name)) return name;
  if (/ agent$/i.test(name)) return "the " + name;
  const app = (value: string) => {
    switch (value.toLowerCase()) {
      case "claude": case "claude-code": case "claude code": return "a Claude Code agent";
      case "claude-desktop": case "claude desktop": return "a Claude Desktop agent";
      case "codex": return "a Codex agent";
      case "cursor": return "a Cursor agent";
      case "antigravity": return "an Antigravity agent";
      default: return "";
    }
  };
  const knownApp = app(name);
  if (knownApp) return knownApp;
  if (!name || /^(main|agent|session|side session|another session|unknown)$/i.test(name))
    return app(tool || "") || "an agent";
  switch (name.toLowerCase()) {
    case "engineer": case "engineering": return "the engineering agent";
    case "tester": case "testing": return "the testing agent";
    case "reviewer": case "review": return "the review agent";
    case "coordinator": return "the coordinator agent";
    // A role is one to three lower-case words; anything else is a session's title, so name the app and keep the title.
    default: return !/[A-Z]/.test(name) && name.split(" ").length <= 3 ? "the " + name + " agent" : (app(tool || "") || "an agent") + " (" + name + ")";
  }
}
