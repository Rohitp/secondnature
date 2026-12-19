# Brief for Claude Design: muninn, the whole product

Status: **to send** (30 Nov 2026, second version: one product flow, and traces in detail).
Paste everything below the line into Claude Design. Attach `docs/design-language.md` and
screenshots of today's page (`muninn ui`, Lite and Full) and the Claude Code panel. The designs
come back as a canvas and are built from `docs/design/product-flow.md`.

---

You are designing **muninn** (public name **secondnature**), a local tool for a developer who
works with coding agents (Claude Code, Codex, Cursor, Antigravity). Earlier canvases set its look:
"calm and plain" (attached). Keep that look and its rules. This round is the whole product: one
flow, and every screen it needs. The current page grew one feature at a time and is hard to
follow; start from the flow below, not from today's page.

## 1. The product in one paragraph

muninn **records** what the developer's coding agents do, as traces. It **learns** from those
traces what the developer keeps teaching their agents, and suggests short **lessons**. The
developer **keeps** the useful ones. muninn **tells** agents the kept lessons at the right moment.
When an agent still gets something wrong, the developer **corrects** it once. muninn then
**checks** every later trace to show whether each lesson works. Everything stays on the
developer's machine.

## 2. The product flow

This is the spine of the design. Every screen belongs to one stage.

```
   ┌──────────────────────────────────────────────────────────────────────────┐
   │                                                                          │
   ▼                                                                          │
1. RECORD ──► 2. LEARN ──► 3. KEEP ──► 4. TELL ──► (agents work) ──► 6. CHECK ─┘
 traces of     suggestions   you review   agents are                  did the problem
 every session merged, ≤5    keep / don't told at the                 come back? score
                                          right moment                 each lesson
                                               ▲
                                  5. CORRECT ──┘
                                  "this went wrong"
                                  on any step, in chat
                                  or the panel
```

| Stage | What happens | Who acts | Where the developer sees it |
|---|---|---|---|
| **0. Set up** | One command finds the tools, says what it reads and sends, reads past sessions, shows **the mirror**: what you've been teaching your agents | Developer, once | Terminal, then Home |
| **1. Record** | Every session becomes part of a **run** (a trace): sessions, roles, steps, cost. Automatic | muninn | Runs, a run |
| **2. Learn** | muninn finds moments in traces (a rule you stated, a correction, a failed then fixed command, a reviewer sending work back) and writes a suggestion. A suggestion that adds to an existing lesson becomes an **edit** to it. Facts go to history, not to review | muninn | Home ("3 to review") |
| **3. Keep** | The developer reviews at most 5 at a time: keep, don't keep, reword, change how it's told | Developer | Review |
| **4. Tell** | Kept lessons reach agents: every session, when a word comes up, only when searched, as a setting, or as a file | muninn | Panel ("told this session, because…"), the trace |
| **5. Correct** | The developer marks a step "this went wrong" and says in one line what should have happened. That makes a suggestion (first in Review) and a **case**: a test every later trace is checked against | Developer | Chat, panel, a run's step |
| **6. Check** | Each lesson is checked against each new trace: passed, failed, unknown; told or not told. A lesson that keeps failing comes back to Home with a plainer rewrite | muninn, then developer | Lessons, a lesson, Home |
| **Any time: Ask** | "How did we fix the webhook?" answered from traces, lessons and plans, with sources and dates | Developer | Ask box, chat |
| **Any time: Branch plan** | Agents keep a plan per branch; the developer can read it. **No editing** | Agents | Branches, panel |

### What the developer does, and how often

| How often | What | Time |
|---|---|---|
| Once | Set up, keep the first lessons | 3 minutes |
| Never | Record, learn, tell, check | 0 |
| Now and then | Review up to 5 suggestions | 1 minute |
| When an agent gets it wrong | Say so once | 10 seconds |
| When curious | Read a run, a lesson's score, a branch plan, ask a question | as long as they like |

Design so this table stays true. Anything that asks for more of the developer's time is wrong.

## 3. Traces: what muninn records

Traces are new to muninn's design. They are what everything else points at: a lesson's evidence,
a check result, a correction. Design them carefully.

### The objects

| Object | What it is | Example |
|---|---|---|
| **Run** | One piece of work in one repo: sessions that overlapped or followed each other within 30 minutes | "feat/refunds, 30 Nov 14:02, 74 min" |
| **Session** | One agent's conversation in one tool. In a run each session has a **role** | builder (Claude Code, Opus), reviewer (Codex), qa (a subagent) |
| **Turn** | One message that started work (the developer's, or another agent's brief) and everything the agent did until the next one | "add refunds over the limit" → 38 steps |
| **Step** | One thing that happened | see the next table |

A plain session on its own is a run with one role, "main". A session nobody typed in (another
agent started it) is marked **unattended**: it counts for cost and effort, never as the
developer's words.

### Step kinds

| Step | What it records | Shown as |
|---|---|---|
| You typed | The developer's message (redacted) | the start of a turn |
| Agent replied | The model's reply: tokens in, out, cache read; model; cost | "Opus · 3,672 tokens · $0.018" |
| Command | Shell command, ok / failed / stopped by you, output size | `pnpm test --run` · failed · 412 lines |
| File | Read, edit or search through the agent's own tools, path, part of a file | read `src/refunds.ts` lines 400–480 |
| You stopped it | The developer interrupted the answer | a marker on the timeline |
| Subagent | A subagent the session started: type, task. Opens into its own steps | "Explore · find refund limits · 12 steps" |
| Started a session | A session this one started in the desktop app, with the name it gave it | "started m10-foundations" |
| Message between agents | A brief, a board post, a reply | "builder → reviewer: ready for review" |
| Handoff | Work moved between roles: started, approved, **sent back**, **fixed after approval** | "reviewer sent work back: missing test for limit = 0" |
| **muninn told** | A lesson muninn sent the agent: which, how (session start, a word, a failed command, search), why | "told: Run tests with `pnpm test --run` · because `vitest` came up" |
| **Check** | A lesson's check on this step: passed / failed | "happened again: bare `vitest`" |
| Wait | A gap: waiting for the developer, or idle | folded: "37 min waiting for you" |
| Usage limit | The tool's usage limit was hit | marker |

Marks muninn adds to steps, drawn as small tags on the step:

- **wasted**: a loop, a re-read of an unchanged file, a huge output. Says how many tokens.
- **lesson came from here**: the moment a suggestion was learned from.
- **marked wrong**: the developer's correction, with their line.

### What a trace never holds

- Full command output: only its size and a short, redacted start.
- Anything the developer wrapped in `<private>…</private>`.
- Code, unless a session quoted it.

### Screens for traces

**Runs (list).** One line per run, newest first: when, repo and branch, roles, time, cost, and
one plain sentence of what happened ("Reviewer sent work back once; one fix after approval").
Filters: with a team / just me / nobody typed; has a failed check; has a correction. A small mark
when muninn told something in that run.

**A run.** Design these parts:

1. **Header sentence**: "Builder, reviewer and qa worked 74 min on feat/refunds. The reviewer sent
   work back once and one fix was needed after approval. About $11.40."
2. **What went wrong** (only when something did): handoffs that went backwards, failed checks,
   corrections. Each links to its step.
3. **Lanes**: one lane per role, side by side in time, handoffs drawn between lanes. Long waits
   folded. A plain session is one lane.
4. **Turns, then steps**: inside a lane, the turns as rows; open one to see its steps. Repeated
   commands grouped ("ran `pnpm test --run` 6 times, 5 failed"). This keeps a 600-step session
   readable.
5. **Step detail**: opens under the step: what kind of step, its facts (time, tokens, cost,
   ok/failed), its short text, its tags. Action: **This went wrong**.
6. **What muninn did in this run** (a side column, or a section below): lessons told to each role,
   their check results here, suggestions learned from this run.
7. **Open step by step in Tracehare**, shown only when Tracehare is running (Tracehare is a separate
   tool with a full step-by-step viewer; muninn can hand a run to it).

Which step opens first: a step linked to, else the first correction, else the first failed check,
else the first send-back, else nothing.

**A step, marked wrong.** A one-line box: "What should the agent have done?", with the step quoted
above it. Saved: "Saved. It's first in Review, and later runs will be checked for it."

## 4. What changes from today

| Today | In this design |
|---|---|
| 83 suggestions waiting; the page shows the big number | At most 5 shown. The rest wait, unseen |
| Near-duplicates as separate cards, "close to lesson X" | An **edit to the older lesson** (before/after) |
| Facts wait for review like rules | Facts go to history, searchable, never reviewed |
| Lessons, proposals (ask-first rules, skills, CLAUDE.md edits, output trims) and out-of-date lines on separate tabs | **One list of lessons.** How each reaches agents is a property |
| "Did it work?" mostly "can't tell" | One sentence per lesson from its checks |
| The developer can edit the plan | **The plan is for agents.** Read only |
| Runs are totals only | Runs are traces with turns and steps |
| Tabs: Home, Lessons (4 sub-tabs), Plan, Impact, Activity, Settings | **Lite:** Home, Lessons, Ask. **Full:** adds Runs, Branches, Settings |
| No way to say "that was wrong" | **This went wrong**, three ways in |

## 5. Who it's for, and demo data

- **Dev**: one developer, their laptop, several repos, mostly Claude Code. Lives in the agent chat.
  Opens the page for a minute now and then. Doesn't want a dashboard.
- **Dev running a team of agents**: starts sessions that start others, leaves them running. Wants
  to know how the run went and whether a reviewer let a mistake through.

Demo data, consistent everywhere:

- Repo `shop-api`, branches `main` and `feat/refunds`. Second repo `web-app`.
- 212 past sessions: Claude Code 180, Codex 20, Cursor 12.
- Kept lessons: "Run tests with `pnpm test --run`, never bare `vitest`" (every session; told in 9
  sessions, happened in 1; before: 5 of 6). "Before pushing, fetch and check `main` moved" (when
  "push" comes up). "Explain any tool or setting in plain words before naming it" (every session,
  every repo; can't be checked by a rule, checked by your Claude).
- Waiting: 3 suggestions. One is an edit: add "and check `git status` first" to "Stage only the
  files you changed".
- The run: `feat/refunds`, 30 Nov 14:02, 74 min, about $11.40. Coordinator (Claude Code) started
  builder (Claude Code) and reviewer (Codex); builder started a qa subagent. 412 steps. Reviewer
  sent work back once ("missing test for limit = 0"); one fix after approval. muninn told the
  builder 4 lessons and the reviewer 1; the `vitest` lesson's check failed once, at step 188.

## 6. Surfaces

| Surface | Notes |
|---|---|
| **Web page** (`muninn ui`, localhost) | Lite and Full, a small header switch that says which you're in. Works at phone width, without looking like a phone app on a desktop |
| **Claude Code panel** | Narrow, beside the agent chat, in the app's theme. Extends the existing "next step first" panel |
| **Terminal** | 80 columns, no colour needed to understand it. `muninn setup`, `muninn` (what needs you), `muninn review`, `muninn runs` |
| **Agent chat** | What the agent says when muninn told it something, and when the developer says "remember that…" or "that was wrong" |

## 7. The flows to walk through

Design each on a "Start here: flows" board: who, the goal, then each step on its artboard in the
right state. Priority order; finish A to E well before the rest.

**A. Set up and the mirror** (stage 0). Terminal setup → Home: "Across 212 sessions you told your
agents the same 6 things more than once", the top 5 merged, each with evidence and dates → keep in
one click each → "Your agents will be told these from the next session." States: no sessions
found; no Claude login (repeats still work in your own words); a tool unticked.

**B. Review** (stages 2–3). Home's one next step "3 new lessons to review" → Review with three card
types: a new lesson; an edit to a kept lesson (before/after); a change to a file or setting, with
the exact change and "can be undone" → keep / don't keep / reword / change how it's told →
budget reached: keeping an 11th every-session lesson asks which one to tell less often.

**C. A run** (stage 1, Full). Runs → the demo run → "What went wrong" → the send-back in the lanes
→ the reviewer's turn → step 188 with its failed check → What muninn did in this run.

**D. "That was wrong"** (stage 5). Three ways in, one result: in chat ("that was wrong, run the
tests before saying it's done": the agent confirms and quotes it); in the panel on the last thing
the agent did; on a run's step. Then Review, with it first and marked "you said this".

**E. Did it work?** (stage 6). Lessons list with one sentence each → a lesson's page: wording, how
it's told, evidence, check results by session (told / not told), edit history → a lesson that isn't
working on Home: "Told in 6 sessions, happened in 4. Here's a plainer wording." → a lesson with an
end date: "This was for until 1 Dec. Retire it?"

**F. Daily work in the panel** (stage 4). Told this session, each with "because…"; where this
branch stands (read only); one next step if any; This went wrong.

**G. Ask.** The Ask box on every page; an answer with sources and dates; follow-ups; the empty
state with 3 suggested questions from recent work.

**H. Branches** (Full). One row per branch: goal, last activity, which agent wrote last → a branch:
goal, where it stands, next, decisions with dates, done; each part says which session updated it.
One line: "Agents keep this plan. To change it, tell an agent."

**I. Terminal.** `muninn` with nothing after it (what needs you, in 5 lines), `muninn review`,
`muninn runs` (the runs list as text, and one run's header sentence and what went wrong).

## 8. Screens

| Screen | View |
|---|---|
| Home: one next step, the last few things told, one sentence about the week | Lite, Full |
| Review: three card types | Lite, Full |
| Lessons: one list; filter by how it's told and by working / not working / not needed lately | Lite, Full |
| A lesson: wording, how it's told, evidence, check results, edit history | Lite, Full |
| Ask | Lite, Full |
| Runs, a run, a step marked wrong | Full |
| Branches, a branch | Full |
| Settings: when muninn speaks up, tools, every-session budget, privacy, PLAN.md on/off | Full |
| Claude Code panel | — |
| Terminal: setup, `muninn`, `review`, `runs` | — |

Empty and error states for each: no repo picked, nothing to review, no runs yet, a run still going,
no Claude login, a lesson that couldn't be told (a tool with no hooks), a check that can't run.

## 9. Rules

- Everything in `design-language.md`: one heading and one sentence first; at most one solid button
  per screen; every act says why; numbers live in sentences; literal words, no metaphors.
- Never show a count of waiting suggestions above 5.
- Never offer editing on the plan.
- Unknown is never shown as zero or as a pass: unknown cost says unknown; a check that can't run
  says so.
- Lite never shows a greyed-out Full feature; one quiet line says what Full adds.
- Words: "told your agents", "keep / don't keep", "the problem came back", "every session / when a
  word comes up / only when searched", "not needed lately", "this went wrong", "run", "step".
