# muninn: product model, flows and the tech behind them

Status: **proposed** (30 Nov 2026). For discussion. Nothing here is built.

This replaces the screen-by-screen growth of the last month with one model of what muninn is.
It builds on [runs, lessons and evals](runs-lessons-evals.md) (the learning loop) and keeps the
[design language](../design-language.md) (calm and plain). The brief for Claude Design is
[claude-design-brief.md](claude-design-brief.md).

## 1. Why a redesign

What the engineer runs into today, measured on `main` at `aec1436` and in `~/.muninn`:

- **Too many lessons.** 83 suggestions waiting, 21 kept. In this repo, 35 waiting and 9 kept.
- **Duplicates.** About a third of the waiting suggestions here say "close to lesson X". Two pairs
  are the same lesson in different words (`cca23885` / `90aed09f`, `918a3f6d` / `7006306c`).
- **The wrong things become lessons.** The largest group waiting is 28 "noticed" notes: facts like
  "`deliveries.repo` is the session's repo". Those are for search, not for telling agents.
- **Six kinds of thing that are really one.** Lessons, notes, proposals (ask-first rules, skills,
  CLAUDE.md edits, output trims), out-of-date memory lines, triggers and lesson questions each have
  their own table and their own place on the page. To the engineer they are all "something
  agents will be told, waiting for my OK".
- **The plan is edited in two places.** Agents write notes, muninn rewrites the plan, and the page
  also lets the engineer tick items, add steps and edit the goal. The engineer has said the plan
  is only for agents.
- **Proof that mostly says "can't tell".** 5 of 9 kept lessons here.
- **Nine places to look.** Home, Lessons (4 tabs), Plan, Impact, Activity, Settings, Ask, the
  Claude Code panel, and about 25 commands.

## 2. Decisions

One per line. Each is open to debate; the ones marked **(decided)** came from the engineer.

1. **The plan is for agents. (decided, 30 Nov)** Agents write `plan_note`s, muninn rewrites the
   plan, agents read it. The engineer can read it but not edit it. No checkboxes, no "add a next
   step", no goal editing. To change the plan, the engineer tells an agent, and the agent's note
   changes it. Optional `PLAN.md` in the repo stays, written by muninn only.
2. **One object the engineer reviews: a lesson.** A lesson is "something agents get told". How it
   reaches them is a property, not a separate kind:
   - told **every session**,
   - told **when a word comes up**,
   - told **only when searched**,
   - **as a setting**: an ask-first rule in `.claude/settings.local.json`,
   - **as a file**: a skill, an output trim script, an edit to CLAUDE.md or AGENTS.md.
   Proposals and out-of-date memory lines become lessons of the last two kinds.
3. **Facts are not lessons.** "Noticed" and "explained" notes go straight to history, searchable by
   agents and by Ask, and never wait for review. If one keeps being needed, it can be promoted.
4. **Merge on arrival.** A new suggestion is compared with every lesson, kept or waiting or turned
   down. The writer picks one of: new lesson, **add to an existing lesson** (a small edit,
   shown as a before/after), already covered (adds evidence only), or noise. Only "new" makes a new
   card. Turned-down lessons block their look-alikes (as today).
5. **A budget for what's told every session.** At most 10 per repo plus 5 for every repo. Past that,
   muninn asks which one to move to "when a word comes up" or "when searched". This keeps the
   start of every session short.
6. **At most 5 to review at a time,** ranked: seen in more sessions, has a check, costs more when it
   happens. The rest wait in order and are never shown as a big number.
7. **Every lesson has a check and a score** (see the [learning loop](runs-lessons-evals.md) §4):
   per session, passed / failed / unknown, split by told vs not told. The page shows one sentence per
   lesson: "Told in 9 sessions, the problem came back in 1. Before you kept it: 5 of 6."
8. **Lessons end.** A lesson can have an end date ("until CI minutes reset on 1 Dec"). A lesson that
   keeps failing is offered for rewrite or retirement. Nothing is removed without the engineer.
9. **Runs are the record.** Every session is a run (a plain session is a run with one role). The
   engineer can open any run and mark a step "this went wrong", which makes a lesson (decision 4
   still applies) and a case that every later session is checked against.
10. **Two views, as now:** **Lite** is Home, Lessons and Ask. **Full** adds Runs, Branches
    (read-only plans) and Settings. Impact and Activity stop being tabs: their content moves into
    each lesson's score and into Runs.

## 3. The objects

| Object | What it is | Who writes it | Engineer can |
|---|---|---|---|
| **Lesson** | Something agents get told, with how and when | muninn suggests, engineer keeps | keep, don't keep, edit wording, change how it's told, switch off, retire |
| **Run** | What agents did: sessions, roles, steps, cost, handoffs | muninn, from logs | read, open in Tracehare, mark a step "this went wrong" |
| **Case** | A marked step plus "what should have happened" | engineer | edit, delete |
| **Check result** | Did a lesson's problem happen in this session | muninn | read |
| **Plan** | A branch's goal, where it stands, next, decisions | muninn, from agents' notes | read only |
| **History** | Every exchange, redacted, plus facts and notes | muninn | search, ask |

## 4. The flows

### A. First run: the mirror

1. `npx secondnature setup`: finds tools, says what it reads and sends, reads past sessions.
2. Opens the page on **Home**: "Across 212 sessions you told your agents the same 6 things more
   than once." The top 5, already merged, each with its sessions and dates.
3. Keep in one click each. Nothing else on the page asks for anything.

### B. Daily work: invisible

1. Agents are told kept lessons at the right moment (hooks, rules files, MCP).
2. The Claude Code panel shows what was told this session and why, and where the branch stands.
3. Nothing on the web page changes the engineer's day unless something needs them.

### C. Review: a minute, now and then

1. Home shows **one** next step. When there are suggestions: "3 new lessons to review."
2. The review shows up to 5. Each card: the lesson, how it would be told, why (the evidence, with
   dates), and whether it can be checked.
3. A suggestion that updates an older lesson shows as a before/after edit, not a new card.
4. Keep / don't keep / edit. Done.

### D. "That was wrong": manual learning

Three ways in, one result:

- In a chat: "that was wrong, it should have run the tests first" → the agent calls muninn's
  `suggest_lesson` with the step it's about.
- In the panel: **This went wrong** on what the agent just did.
- On a run page: **This went wrong** on a step.

Result: a case, and a lesson suggestion at the top of the review (or an edit to an existing lesson).

### E. Did it work?

1. Each kept lesson carries its sentence (decision 7).
2. A lesson that keeps failing moves to Home as the next step: "Agents were told X in 6 sessions and
   it happened in 4. Rewrite it?" With a suggested rewrite.
3. `muninn report --page` stays the shareable proof.

### F. Agent teams and long runs (Full)

1. **Runs**: a list of runs, newest first, one line each (roles, time, cost, sent back, fixes after
   approval).
2. **A run**: roles side by side, handoffs between them, the lessons each role was told, and the
   check results. "Open in Tracehare" for step-by-step, when tracehare-lite is running.
3. A send-back or a fix after approval offers a role lesson (as today).

### G. Ask

The Ask box on every page, and `muninn ask`, and MCP in any chat. Answers cite lessons, plans and
sessions with dates.

### H. Where a branch stands (Full)

**Branches**: one row per branch with its goal and last activity. A branch page shows the plan,
read-only, with "updated by <session> at <time>" on each part.

## 5. Tech changes

| Area | Today | Change |
|---|---|---|
| Lesson kinds | `lessons`, `proposals`, `memory_lines`, `lesson_questions`, `triggers` | `lessons` gains `delivery` (`every_session`, `keyword`, `search`, `setting`, `file`) and `payload`; proposals and memory lines migrate in. One review queue |
| Notes | `kind='note'` lessons, waiting for review | A `facts` table (or chunks tagged as facts), searchable, never reviewed |
| Dedup | Writer per moment; vector match ≥ cutoff adds evidence; "close to" shown on the card | Writer gets the 5 nearest lessons and returns `new` / `update <id>` / `covered <id>` / `noise`. `update` stores a pending edit on the older lesson. One-time pass over today's 83 waiting |
| Budget | none | Count of `every_session` lessons per repo; keep refuses past the budget with a choice |
| Checks | `proof.ts`, `effect.ts` guess from moments coming back | `checks` table: lesson, session, told, result, quote. Detectors run as checks; an AI judge for the rest, capped per day |
| End dates | none | `lessons.until`; delivery skips past it; Home asks to retire |
| Runs | `runs` JSON blob | A trace store: sessions, turns, steps and marks (§5a); deliveries recorded as steps; export in Tracehare's shape |
| Cases | none | `cases` table: step, run, what should have happened, check |
| Plan | `POST /api/plan` with add / edit / close / reopen / status | Remove engineer edits from the page and API; keep `plan_note` and muninn's rewrite |
| Page | 6 tabs, 4 lesson sub-tabs | Lite: Home, Lessons, Ask. Full: + Runs, Branches, Settings |
| CLI | ~25 commands | Keep `setup`, `ui`, `review`, `ask`, `recall`, `runs`, `report`, `share`, `pr`. The rest become flags or page actions. To list per command when built |

## 5a. The trace store

What the brief calls a trace, in tables. Built from the logs muninn already reads
(`src/logs/types.ts`: typed, agent, cmd, file, interrupt; plus subagents, launches, agent
messages, team events, workflow runs, deliveries).

| Table | Key | Holds |
|---|---|---|
| `runs` (exists) | run id | repo, branch, started/ended, roles, totals, the header sentence. The JSON blob stays as the summary |
| `run_sessions` | run, session | role, tool, model, worktree, started by, title, unattended |
| `turns` | session, seq | who started it (developer / an agent / a brief), first step, last step, tokens, cost |
| `steps` | session, seq | turn, kind, ts, ok / failed / stopped, short redacted text (≤ 300 chars), size, tokens, cost, `chunk_id` pointing at the full redacted text in `chunks`, parent step (for a subagent) |
| `step_marks` | step, mark | `wasted` (tokens), `moment` (lesson id), `told` (delivery id), `check` (lesson, result), `wrong` (case id) |

Rules:

- **Step ids are stable**: `session + seq`, where seq is the event's position in the log. Re-reading
  a growing log appends, never renumbers. Everything that points at a step (evidence, checks, cases)
  uses this id.
- **Deliveries become steps.** A `deliveries` row with a session gets a `told` step at its time,
  placed by timestamp between the log's events.
- **Handoffs are steps** in both lanes (sent in one, received in the other), joined by the handoff.
- **Grouping is a view, not storage.** "Ran `pnpm test --run` 6 times, 5 failed" is drawn from
  consecutive command steps with the same normalised command.
- **Size.** A 600-step session is about 600 rows of ≤ 300 chars: ~200 kB. Full text stays in
  `chunks` and the log archive, as now. Purge and `<private>` apply as today.
- **Backfill**: steps are built for past sessions from the archive on the first scan after the
  migration, newest first, in the background.

**Export to Tracehare** (`muninn runs export <id>` and "Open in Tracehare"), in Tracehare's JSON
ingest shape (`agent-workbench/docs/ingest-json.md`):

| muninn | Tracehare |
|---|---|
| run | run (`agent` = repo, `name` = branch, `tags.roles`) |
| session | step of kind `agent`, child of the run, `name` = role |
| subagent | step of kind `agent`, child of its session |
| agent replied | `model_call` with model and tokens |
| command, file | `tool_call`, `tool_name` = `bash` / `read` / `edit` / `search`, status from failed |
| waiting for the developer | `approval_wait` with `requested_from` = developer |
| handoff approved / sent back | `decision` |
| muninn told, check, marked wrong | `other`, with `muninn.*` attributes |

Tracehare's checks then run on muninn's runs as they are, and lesson check results go out as
`tracehare.eval/v1` (suite = repo lessons, case = lesson, attempt = session).

## 6. Build order

Each step ships on its own branch and PR.

1. **Plan read-only.** Remove plan editing from the page and API. Small, and decided.
2. **Facts out of review.** Notes stop waiting for review; existing waiting notes move to history.
   This alone takes 30 of the 83 waiting away.
3. **Merge on arrival**, plus a one-time merge pass over what's waiting.
4. **One lesson object.** Proposals and memory lines become lessons with a delivery kind.
5. **Review of 5, the budget, end dates.**
6. **Checks and scores** per lesson.
7. **Runs with steps, cases, "This went wrong".**
8. **The new page** from the Claude Design canvas, once it's back.
