# Runs, lessons and evals: one learning loop

Status: **for debate** (30 Nov 2026). Nothing here is built.

## The question

muninn already learns lessons from sessions. Tracehare (agent-workbench) already stores runs and
turns them into eval cases. Should muninn keep runs like Tracehare does, and put lessons on top of
them, so that:

- **auto learning** = muninn finds a problem in a run and proposes a lesson, and
- **manual learning** = the engineer marks a run as wrong, says what right looks like, and that
  becomes a test (an eval) that any lesson has to pass?

Short answer: **yes, but borrow Tracehare's shape, not its server.** muninn should keep runs as
proper step-by-step records, give every lesson a check that says whether its problem happened, and
let the engineer turn any bad moment into a case by hand. The rest of this doc says why and how.

## 1. What muninn has today (checked against `main`, `aec1436`)

| Part | What it is | Where |
|---|---|---|
| Session store | Every exchange, redacted, with a vector for search. 136 sessions indexed here | `chunks`, `chunks_v` tables; `muninn recall` |
| Runs | Sessions that worked together, with roles, tokens, cost, handoffs (approved, sent back, rework). 128 stored | `src/workflow/runs.ts`, `runs` table (one JSON blob per run) |
| Moments → lessons | 24 detectors (`repeat`, `correction`, `failure_then_fix`, `wrong_path`, `sent_back` ...) find moments; your Claude writes a lesson; it waits for you | `src/learn/signals.ts`, `pipeline.ts` |
| Delivery | Hooks tell agents at session start, on a keyword, on a failed command, per role | `src/deliver/` , `deliveries` table |
| Proof | "Worked / came back / too early" per lesson, after 3 sessions; stale check; per-role before/after on runs | `src/learn/proof.ts`, `src/workflow/effect.ts` |
| Plans, handoffs | Per-branch plan, where-you-left-off notes | `src/plan/`, `src/handoff/` |

What the numbers in your own store say:

- **Review is the bottleneck.** 21 lessons live, 83 waiting, 2 rejected. In this repo: 9 kept, 35
  waiting, and about a third of the waiting ones are marked "close to" another lesson.
- **Most lessons can't be judged.** 5 of 9 kept lessons here say "muninn can't tell from your
  messages alone whether this exact problem came back". The detector that found the problem is not
  the thing that measures it afterwards.
- **The thumbs up/down on a lesson has never been used.** The `feedback` table has 0 rows.
- **Runs are a summary, not a record.** A run is one JSON blob of totals and handoffs. You can't open
  a run and point at step 41 and say "this is where it went wrong".

## 2. What Tracehare has that muninn doesn't

From `agent-workbench/docs/runs-to-tests.md`, `quality-loop.md`, `eval-format.md`, `design/lite.md`:

| Tracehare idea | What it means | muninn today |
|---|---|---|
| Trace = timeline of steps | Every model call, tool call and wait, with time and cost | Only totals per session |
| Label on a run or step | A person writes "correct answer" or "note" on a step; the record never changes | Nothing; the `feedback` table is per lesson, unused |
| Run → eval case | A labelled step becomes a test case with input and expected answer, linked back to its run | Nothing |
| Checks on every run | Configured rules (cost, status, tools called, output words) say pass / fail / **unknown** | Detectors find moments, but don't run as pass/fail on every session |
| Eval diff + noise check | Compare two eval runs case by case: worse, missing, new, better; flaky cases marked noisy | `effect.ts` compares before/after rates, no per-case view, no noise |
| Files in git | `tracehare.eval/v1` JSON, reviewable in PRs | `muninn share` puts lessons in git, not results |

The two products are two halves of the same loop. Tracehare is strong on **"what happened, and did
my change make it worse"**. muninn is strong on **"what should the agent be told so it doesn't
happen again"**. Neither closes the loop alone.

## 3. What the outside memory tools do

The finding that matters most: **almost no memory product measures whether its memory helped an
agent finish real work.** They report scores on LoCoMo and LongMemEval, which ask questions about a
long chat, and the vendors dispute each other's numbers. In Mem0's own paper, putting the whole
chat in the prompt (72.9%) beat Mem0 (66.9%). Letta showed a plain file plus grep (74.0%) beating
Mem0 too. The research systems that *did* measure task success (ExpeL, ACE, Agent Workflow
Memory, Dynamic Cheatsheet) all score each memory by whether it helped and drop the ones that
don't.

| Tool | What it stores | Who adds it | How it handles old or wrong items | Proof it helps |
|---|---|---|---|---|
| mem0 | Short facts per user, agent or run | Automatic. 2025: model picks add / update / delete / do nothing. 2026: add only | Graph version marks a contradicted link invalid | Chat benchmarks only |
| Letta | Labelled memory blocks always in the prompt; now a git-tracked folder | The agent itself; a background "sleep-time" agent tidies it | Background rewrites, no human approval | Chat benchmarks |
| Zep / Graphiti | Facts as graph links, each tied to its source | Automatic | Two timelines per fact; contradicted facts get an end date, not deleted | Chat benchmarks |
| LangMem | Facts, past successes, and the agent's own instructions | Automatic; a prompt optimiser rewrites instructions from scored runs | Model merges and retires | None published |
| Claude Code memory | `CLAUDE.md` (people) and auto memory (Claude), one-line index | Mixed | Timestamps; index capped at 200 lines | None |
| claude-mem | Observations from every tool call | Automatic, a second "observer" agent | None described | Says its token saving "is not measured" |
| ByteRover | A tree of project knowledge | Proposed, then approve / reject | Git-style versions | Chat benchmark; repo archived Sep 2026 |
| **muninn** | Lessons with evidence, per role | Proposed, **you keep** | Stale check, retire | Before/after per lesson, but mostly "can't tell" |

So muninn's human review step and per-lesson proof are already ahead of the products. What it's
missing is the part the research systems have: a reliable pass/fail signal per lesson per session.
That is Layer 2 below.

## 4. The design: one loop, three layers

```
  sessions ──► RUNS (steps) ──► CHECKS ──► moments ──► LESSONS ──► delivered ──► CHECKS again
                    ▲              │                      ▲                          │
                    │              └──── fail ────────────┤                          │
          engineer labels a step ──► CASE ────────────────┘        did it pass? ◄─────┘
```

### Layer 1. Runs as records (the run store)

What changes: a run keeps its **steps**, not just totals. A step is one thing that happened: the
engineer's message, a model reply, a tool call and its result, a handoff, a lesson muninn delivered.
Each step has a stable id, so a label, a moment or a lesson's evidence can point at it.

- Store steps in a `steps` table (run id, session, seq, kind, tool, short text, tokens, ok/failed,
  ts). Keep the big text where it already is (`chunks`, the archive), and point to it.
- Write the step list in Tracehare's trace shape (the same fields its JSON ingest takes), so
  `tracehare-lite` can open a muninn run in its run viewer. **muninn does not build a second run
  viewer.** The muninn page links "open in Tracehare" when lite is running.
- Deliveries become steps too: "muninn told the builder lesson f7c1e614 here". That is what makes
  the next layer measurable.

### Layer 2. Checks: every lesson can say pass or fail

This is the missing piece. Today a lesson is text; whether it worked is guessed from whether a
similar moment shows up again. Instead each lesson gets a **check**: a small rule that looks at a
session and says `passed`, `failed` or `unknown`, the same three answers Tracehare's checks give.

- Most checks come free from the detector that found the lesson. `failure_then_fix` already knows
  the failing command; `wrong_path` knows the wrong path; `wait_loop` knows the `sleep; gh pr
  checks` pattern. The check is that detector, narrowed to this lesson's evidence.
- Lessons about how agents talk to you ("explain jargon first") have no clean code check. Those get
  an **AI judge check**: your Claude reads the session's replies against the lesson and says
  passed / failed / unknown, with a quote. Cheap, because it runs only on sessions where the lesson
  was delivered, and capped per day.
- `unknown` is never a pass. A lesson with no check that can run says so on the page.

Each check result is a row: lesson, session, told (yes/no), result, quote. That gives you, per
lesson:

- **failure rate when told vs not told.** Not told happens naturally: Codex wasn't getting lessons,
  sessions where the keyword never came up, sessions before it was kept. That is a free A/B test.
- **Helpful / harmful counts.** A lesson that is told and fails again and again is not working and
  gets flagged to be rewritten or retired, without you having to notice.

These check results are written as `tracehare.eval/v1` files (suite = the repo's lessons, case =
one lesson, attempt = one session). Then Tracehare's eval diff and noise check work on them as
they are: "after you changed the wording of lesson X, it got worse in 3 sessions" is just an eval
diff.

### Layer 3. Cases: manual learning

This is the "evals" half you described. On any run, the engineer can press **This went wrong** on
a step, and write in one line what should have happened. That makes a **case**:

- the step, its run, and the context before it (from the run store),
- what should have happened (your words),
- a check (muninn drafts it from your words; you can edit it).

A case does two things:

1. **It becomes a lesson right away**, with your words as the evidence, skipping the wait for a
   detector to see the problem twice. Manual learning is the fast path.
2. **It stays as a test.** Every later session is checked against it. If the problem comes back,
   the lesson that covers it is marked as not working.

Optional and costly, so off by default: **replay**. muninn re-runs a case's context through a
headless agent (`claude -p` / `codex exec`) with and without the lesson, a few times each, and
judges both. That is the only way to test a lesson before it reaches a real session. It costs real
tokens, so it runs only when you ask ("test this lesson") and shows its price first.

### Where today's pieces go

| Today | In this design |
|---|---|
| `runs` JSON blob | Runs plus a `steps` table; the blob stays as the run's summary |
| 24 detectors | Find moments (as now) **and** serve as lesson checks |
| `proof.ts` "came back" | Replaced by check results: told vs not told, per session |
| `effect.ts` per-role before/after | Same, but per case, with Tracehare's noise rule |
| `feedback` table (unused) | Dropped in favour of labels on steps |
| "Close to lesson X" | Merged automatically (see §5) |

## 5. Fixing the review bottleneck

83 suggestions waiting means auto learning makes more than you can read. Three changes, in order:

1. **Merge before asking.** When a new suggestion is close to an existing one, muninn updates the
   older lesson (adds the new detail, keeps both pieces of evidence) and shows you one change, not
   two cards. This is how mem0 handles new memories (add, update, delete or do nothing), and it
   is what you asked for in the waiting lesson `66943d5b`.
2. **Show only suggestions with a check that can fail.** A suggestion with evidence from 2+
   sessions and a working check goes to the top. One-off notes ("`deliveries.repo` is the session's
   repo") go to a quieter "notes" pile that's searchable but never told.
3. **Expiry dates.** Some lessons are true for a while: "GitHub Actions is out of minutes until 1
   December". A lesson can have an end date, after which it stops being told and asks whether to
   retire it.

What stays the same: **nothing reaches an agent until you keep it.** Auto learning proposes;
you decide. The check results just make that decision easier and tell you later if it was wrong.

## 6. Options to debate

### Option A. muninn records, Tracehare shows (recommended)

muninn keeps runs with steps and writes lesson checks as eval files. `tracehare-lite` is the
viewer and the diff. muninn's page keeps lessons, plans and asking.

- For: no second run viewer or diff engine; one eval format across both products; muninn's runs
  become the first real dogfood data for tracehare-lite.
- Against: two installs to get the full picture (Node for muninn, `uv` for tracehare-lite). Lessons
  still work without Tracehare; only the run viewer and diff need it.

### Option B. Build it all inside muninn

muninn gets its own run viewer, case editor and diff.

- For: one install, one page.
- Against: rebuilds what agent-workbench already has (run viewer, diff, noise check), in a second
  language, and the two drift apart.

### Option C. Merge the products

muninn becomes Tracehare's "coding agent" mode.

- For: one story: "see what your agents did, and teach them".
- Against: very different users (a developer's own coding agents vs a team's production agents),
  different stacks, and muninn's privacy promise (nothing leaves the laptop) is simpler alone. Too
  early.

**Recommendation: A.** Share the formats, not the code. If tracehare-lite never ships, muninn
still gets checks and cases, which are most of the value; it just lacks a pretty run viewer.

## 7. Build order (each step is useful on its own)

1. **Lesson checks from existing detectors**, written per session. The page shows "failed 2 of 9
   sessions where it was told, 5 of 6 where it wasn't" instead of "can't tell". No new UI beyond a
   line per lesson.
2. **Merge-before-asking** for close suggestions, and expiry dates.
3. **Steps table** and deliveries as steps. Export a run in Tracehare's trace shape.
4. **"This went wrong" on a step** → case → lesson + check. In the MCP server too, so you can say
   "that was wrong, it should have…" in chat.
5. **AI judge checks** for lessons with no code check.
6. **Check results as `tracehare.eval/v1`**, diffed with tracehare-lite.
7. **Replay**, opt-in, priced first.

## 8. Outside tools: what to borrow and what to avoid

### Borrow

- **Helpful / harmful counts per lesson** (ExpeL, ACE). ExpeL starts each insight at 2, moves it up
  or down, and drops it at 0. muninn's version: check results move the count; at a low score the
  lesson is flagged for you to rewrite or retire. It is never removed without you.
- **Small edits, never a full rewrite** (ACE). ACE measured a model asked to rewrite the whole
  context shrinking it from 18,282 tokens to 122 and doing worse than no memory at all. muninn's
  plan rewrite and `CLAUDE.md` edit proposals should stay as separate small edits.
- **End dates instead of deletion** (Graphiti). A lesson that stops being true gets an end date and
  stays searchable ("what did we tell agents in November?").
- **Merge on arrival** (mem0's add / update / delete / do nothing). For §5.1.
- **Short index first, full text on request** (Claude Code `MEMORY.md`, claude-mem). muninn already
  does most of this with "only when searched"; cap the always-told list.
- **Traces to test sets** (Langfuse, Braintrust, OpenAI trace grading). Layer 3. Braintrust's
  assistant even drafts the scoring function from a failure, which is the "muninn drafts the check
  from your words" step.

### Avoid

- **Learning with no approval.** Letta's background agents change memory with no human step.
  ACE shows learning from bad feedback makes things worse (−3.4 points on one finance task).
- **Chat benchmarks as proof.** They measure finding a fact in a long chat, not whether a coding
  agent stopped repeating a mistake. muninn's proof should stay "in your sessions, with your
  lessons, before and after".
- **Storing what the code already says.** Letta's grep result and Claude Code's own guidance agree:
  the agent's search over the code is a strong baseline.

### Sources

- mem0: [paper](https://arxiv.org/html/2504.19413v1), [2026 algorithm](https://mem0.ai/blog/mem0-the-token-efficient-memory-algorithm), [OpenMemory](https://mem0.ai/openmemory)
- Letta: [sleep-time](https://docs.letta.com/guides/agents/architectures/sleeptime), [benchmark post](https://www.letta.com/blog/benchmarking-ai-agent-memory)
- Zep / Graphiti: [README](https://github.com/getzep/graphiti), [paper](https://arxiv.org/abs/2501.13956), [dispute with mem0](https://blog.getzep.com/lies-damn-lies-statistics-is-mem0-really-sota-in-agent-memory/)
- LangMem: [guide](https://langchain-ai.github.io/langmem/concepts/conceptual_guide/)
- Claude Code: [memory docs](https://code.claude.com/docs/en/memory); Anthropic [memory tool](https://platform.claude.com/docs/en/agents-and-tools/tool-use/memory-tool)
- claude-mem: [GitHub](https://github.com/thedotmack/claude-mem); ByteRover: [GitHub](https://github.com/campfirein/cipher)
- Traces to evals: [Langfuse datasets](https://langfuse.com/docs/evaluation/experiments/datasets), [Braintrust Loop](https://www.braintrust.dev/docs/loop/capabilities), [OpenAI trace grading](https://developers.openai.com/api/docs/guides/trace-grading)
- Research: [ExpeL](https://arxiv.org/html/2308.10144), [ACE](https://arxiv.org/html/2510.04618v3), [Agent Workflow Memory](https://arxiv.org/abs/2409.07429), [Dynamic Cheatsheet](https://arxiv.org/abs/2504.07952), [GEPA](https://arxiv.org/abs/2507.19457), [Reflexion](https://arxiv.org/abs/2303.11366)

All numbers are as the vendors or papers report them; none were checked independently.
