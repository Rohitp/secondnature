# Prompt for Claude Design: secondnature, December redesign

Status: **ready to send** (18 Dec 2026). Replaces `claude-design-brief.md` (30 Nov), which split
the product into Lite and Full. That split is dropped: there is one product, the full one.

**Attach, in this order:**

1. `docs/design/screenshots/current/` — all 7 files. Today's page, dark theme, real data.
   `07-lesson-merge-card-yours.png` is the card the engineer singled out.
2. Tracehare's design system, from `~/projects/agent-workbench/design/system/`:
   `README.md`, `tokens.css`, `tokens.json`, `design-system.json`, and the `fonts/` folder.
3. `docs/design/product-flow.md` (the record → learn → keep → tell → check loop, in detail).

Paste everything below the line.

---

You are redesigning **secondnature** (its command is `muninn`), a local web page a developer
opens beside their coding agents (Claude Code, Codex, Cursor, Antigravity). It reads their past
agent sessions, finds what they keep teaching their agents, and turns that into short **lessons**
it tells agents at the right moment. It also records how teams of agents worked together, and
checks whether each lesson stopped the problem it was kept for.

**The product works.** It has been in daily use for a month. Of 21 lessons the developer kept,
14 stopped the problem and 1 came back. The page is what holds it back. It grew one feature at a
time, and its flow and information hierarchy aren't clear. The screenshots show it as it is today.
Start from the flows below, not from today's layout.

## 1. Look: use Tracehare's design system, as is

Tracehare is the developer's other product, for watching what agents did. secondnature must look
like its sibling. Use the attached `tokens.css`, the fonts (Barlow, Barlow Condensed, B612 Mono)
and the rules in Tracehare's `README.md`: plain paper and ink, one meaning per colour, **passed
is not green**, numbers in sentences with tabular digits, mono only for ids and commands, nothing
under 13 px, Light / Dark / High contrast themes. Reuse Tracehare's components (DataTable, List,
Callout, FactStrip, EmptyState, CommandPalette, AiLabel…) wherever they fit, and name any new one
in Tracehare's style. Anything a model wrote is labelled "AI-written", as Tracehare does.

Today's page uses its own dark blue look (see screenshots). Drop it.

## 2. One product, no Lite and Full

There is one view. Remove the Lite / Full switch. Keep it calm by **hierarchy**, not by hiding:
the next thing that needs the developer first, everything else one click away.

Suggested sections (challenge them if a better grouping comes out of the flows): **Home**,
**Lessons**, **Agents** (runs and the agent board), **Branches** (plans agents keep), **Ask**
(everywhere, ⌘K), **Settings**. Today's "Impact" becomes part of Lessons: whether each lesson
works belongs next to the lesson.

## 3. The five things to get right

These are this round's focus. Each needs a flow on a "Start here: flows" board, then its screens.

### A. Merging lessons

Today a new suggestion that mostly repeats a kept lesson shows a box: "Looks close to a lesson
you kept… **Add this to that lesson**" (screenshot 07). The developer can't tell what the result
will be. Which lesson is it? What will its words be afterwards? Does this one disappear?

Design it as an **edit to the kept lesson**:

- Show the kept lesson's words **before and after**, with the added part marked.
- Lead with one sentence: "This adds 'and say where it appears on the page' to a lesson you kept
  on 21 Nov."
- One main action, **Update the kept lesson**, plus **Keep it as a separate lesson** and
  **Don't keep**.
- Where it came from: the new evidence joins the old evidence, and the date shows which is new.
- Afterwards, the lesson's page shows its edit history: "Updated 18 Dec with what you said in
  Codex on 25 Nov."
- Several suggestions that repeat each other arrive already merged, as one card: "Seen in 3
  sessions". Never as three near-copies.

### B. Low-friction flows

The developer opens this page for a minute now and then. Design so this table stays true:

| How often | What the developer does | Time |
|---|---|---|
| Once | Set up, keep the first lessons | 3 minutes |
| Never | Recording, learning, telling agents, checking | 0 |
| Now and then | Review suggestions | 1 minute |
| When an agent gets it wrong | Say "that was wrong" once | 10 seconds |
| When curious | Read a run, a lesson's record, a branch plan, ask a question | as long as they like |

Rules that follow from it:

- Home shows **one next step**, not a dashboard. Today it says "35 new lessons to review". Show
  at most 5 at a time, best first. The rest wait, uncounted.
- Review is a short queue: keyboard first (K keep, D don't keep, E edit, → next), one card in
  focus, the next one visible underneath.
- Every card says in one line **what agents will be told, when, and why**, before any detail.
- **Something broken comes first, in plain words, with the fix.** Today a raw error fills the top
  of every page (screenshots). Design one calm notice: "Your Claude login expired on 18 Dec, so no
  new notes or lessons are being written. Run `claude auth login` to fix it." With a "Since"
  date, and what still works, folded.

### C. Claude vs Codex (and the other tools)

The developer uses Claude Code most, Codex often, and Cursor and Antigravity a little. Each tool
gets lessons in a different way (hooks, rules files, a plugin, an MCP server), and some only
partly. Codex, for example, needs the developer to approve hooks in its settings first, and for a
while it got no lessons at all without anyone noticing.

Design:

- **A Connections view:** one row per tool, with what it gets ("Told by hooks at session start and
  when a word comes up"), whether that is working ("Last told something 2 hours ago"), and one fix
  when it isn't ("In Codex, open Settings → Hooks and approve muninn's entries").
- **Per lesson:** which tools were told it, and where it worked: "Told in 40 Claude Code
  sessions and 6 Codex sessions. Came back once, in Codex, before Codex was connected."
- **Which AI does muninn's own writing** (summaries, lessons): Claude or Codex, with what it cost
  this month, and a one-click switch when one is out of usage or signed out.
- In lists and runs, a small tool mark beside each session (Claude Code, Codex, Cursor,
  Antigravity) that reads in both light and dark, and in High contrast without colour.

### D. Agents coordinating, and an agent board

Most work now runs in **teams of agents** that start each other: a coordinator starts builders,
reviewers, fixers, sometimes across Claude Code and Codex. Nobody types into most of those
sessions. Today the Activity tab (screenshot 05) is a table of runs with tokens, plus a raw log
of agent lookups with internal names like `local-agent-mode-muninn`.

Design two things:

1. **The agent board.** A live view of the agents working right now, and in the last day, across
   repos. One card or lane per agent: its role, its tool, the task in one line, its state
   (working / waiting for you / blocked / done), and its latest note ("builder: tests pass,
   handing to reviewer"). Agents post these notes themselves, through muninn. Lines between cards
   show who started whom. Whatever is waiting for the developer comes first. This is where the
   developer looks when 6 agents are running and they want to know if any of them need them.
2. **A run, afterwards.** Open a run and read what happened as a story: a header sentence
   ("Coordinator, builder and reviewer worked 74 min on feat/refunds. The reviewer sent work back
   once. About $11.40."), what went wrong (send-backs, fixes after approval, corrections), lanes
   per role side by side in time, and **what muninn told each agent** in that run, with whether
   it helped. Long waits folded. Steps grouped ("ran `pnpm test` 6 times, 5 failed"). Use
   Tracehare's run viewer patterns: this is the same idea at a smaller scale, and muninn can hand
   a run over to Tracehare to open step by step.

Also show **what agents asked muninn** (lookups), in plain words: "The coordinator looked up 'how
we split work between Claude and Codex' and found 10 matches." Never internal tool names.

### E. Explanations

The developer kept, as one of their strongest lessons, "explain in plain words what any tool,
config name or UI label is before using it". The page must follow that itself.

- Every lesson shows **why it exists** in one sentence with a number: "You asked what something
  meant 35 times, including 'what is only when searched?'".
- Every label that names a muninn idea (every session, when a word comes up, only when searched,
  told, came back, run, role, handoff, sent back) has a plain explanation one hover or tap away,
  written once and used everywhere.
- Every number says what it counts: not "1796.8M", but "1.8 billion tokens across 30 runs, mostly
  context agents read".
- "Did it work?" is a sentence, never a bare score: "Told in 9 sessions since you kept it on
  21 Nov. The problem came back once, on 3 Dec, in Codex."
- Unknown is unknown: never a 0 or a pass when muninn can't tell. Say why it can't tell.

## 4. Demo data

Keep it consistent on every artboard:

- Repos `shop-api` (branches `main`, `feat/refunds`) and `web-app`.
- 212 past sessions: Claude Code 180, Codex 20, Cursor 12.
- Kept: "Run tests with `pnpm test --run`, never bare `vitest`" (every session; told in 9 sessions,
  came back in 1). "Before pushing, fetch and check `main` moved" (when "push" comes up). "Explain
  any tool, setting or label in plain words before naming it" (every session, every repo).
- Waiting: 4 suggestions. One is an edit: add "and say where it appears on the page" to the
  "Explain any tool…" lesson.
- The run: `feat/refunds`, 74 min, about $11.40. Coordinator (Claude Code) started builder
  (Claude Code) and reviewer (Codex); builder started a qa subagent. Reviewer sent work back once
  ("missing test for limit = 0").
- The board, now: coordinator working, builder waiting for review, reviewer working in Codex,
  one fixer blocked: "needs the engineer: which payment provider for tests?".
- Broken: Claude login expired 18 Dec.

## 5. Deliver

1. A "Start here: flows" board: A to E above, each as steps on artboards in the right state.
   Finish A, B and D first.
2. Screens: Home, Review (new lesson / edit to a kept lesson / a change to a file or setting),
   Lessons, a lesson, Agents (board), a run, Branches, a branch, Ask, Connections, Settings.
3. For each screen, empty, loading and error states: nothing to review, no runs yet, a run still
   going, signed out, a tool not connected.
4. Light and Dark for Home, Review and the board. High contrast for the board.
5. Widths: 1440 desktop, and 390 phone for Home, Review and the board. On a desktop it should
   not look like a phone app.
6. A short notes page: every new component, and anything you changed from Tracehare's rules and
   why.

Words: "told your agents", "keep / don't keep", "update the kept lesson", "the problem came
back", "every session / when a word comes up / only when searched", "run", "role", "sent back",
"waiting for you". Buttons are a verb and its object. At most one solid button per screen.
