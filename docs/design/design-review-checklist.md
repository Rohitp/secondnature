# Checklist for the Claude Design round

Use this to judge the canvas that comes back from `claude-design-brief.md`. Each line is a yes/no.
Built from research into trace viewers and memory-review screens (30 Nov 2026); sources at the end.

## The run page (traces)

- [ ] **Two views of one run**: a story view (turns as a chat, tool work folded inline) and a
      lanes/timeline view, and clicking in one moves the other. A timeline alone fails.
- [ ] **Each turn's middle steps fold into one block** ("Worked: 38 steps, 4 min, $0.62"), so a
      600-step session reads as ~20 turns. Where the context was compacted is marked.
- [ ] **Repeated steps merge with a count** ("ran `pnpm test --run` ×6, 5 failed"), with a way to
      unroll them.
- [ ] **Whole run fits on one screen first**: colour by step kind, failures in the signal colour,
      then zoom in. Long waits folded.
- [ ] **What went wrong comes first**: a filter or section for only failures, send-backs, failed
      checks and corrections.
- [ ] **Subagents fold**, and can open beside their parent.
- [ ] **Cost and tokens on every row**, adding up to the turn, session and run; cache reads shown
      apart; unknown cost says unknown.
- [ ] **"This went wrong" is one click (or one key) on any step**, and the run opens scrolled to
      the step it was linked from.
- [ ] **muninn's own acts are visible in the run**: "muninn told", "check", "lesson came from
      here".

## Review (lessons)

- [ ] **The why sits on the card**: the evidence with dates, linking to the session and step.
- [ ] **An edit to an existing lesson shows before/after**, with a type tag (new, edit, merge,
      retire). A merge can be undone as one action.
- [ ] **Never more than 5 at a time**, and a way to keep several at once.
- [ ] **Nothing waits forever or vanishes silently**: a suggestion not reviewed stays in order;
      a "remember that…" from chat always lands in Review, never dropped.
- [ ] **Where each lesson came from is labelled**: you wrote it, you said it in chat, muninn
      learned it, a teammate shared it.

## Lessons (did it work)

- [ ] **Each lesson shows where it was used**: which sessions, which agent or role, when, and
      what happened. Like ChatGPT's "Sources" under an answer.
- [ ] **A use can be marked "not relevant here"**, which feeds its score.
- [ ] **Pause without deleting** (today's on/off switch), separate from retire.
- [ ] **Per kind of suggestion: show, or hide.** For example "never suggest output trims".

## Avoid

- [ ] No silent saving: everything muninn adds or changes leaves a visible record.
- [ ] No expanded-by-default loops or retries.
- [ ] No errors only reachable by opening each step.

## Worth adding to the Claude Design prompt

If the first round misses these, send this as a follow-up message:

> Three additions. (1) On a run, give two views that stay in step: turns as a story, with each
> turn's tool work folded into one "Worked: N steps" block, and the lanes view. Merge repeated
> commands with a count. (2) On a lesson, show where it was used, like a "Sources" list: each
> session, the role, and what happened, and let me mark a use "not relevant here". (3) On review
> cards, tag each as new, edit, merge or retire, and let me keep several at once.

## Sources

Traces: [Langfuse agent graphs](https://langfuse.com/docs/observability/features/agent-graphs),
[Langfuse timeline](https://langfuse.com/changelog/2026-08-28-responsive-timeline),
[Langfuse sessions](https://langfuse.com/docs/observability/features/sessions),
[Langfuse annotation queues](https://langfuse.com/docs/evaluation/evaluation-methods/annotation-queues),
[LangSmith threads](https://docs.langchain.com/langsmith/threads),
[LangSmith annotation queues](https://docs.langchain.com/langsmith/annotation-queues),
[Braintrust traces](https://docs.braintrust.dev/guides/traces/view),
[claude-code-log](https://github.com/daaain/claude-code-log),
[ccusage](https://github.com/ryoppippi/ccusage),
[Devin session tools](https://docs.devin.ai/work-with-devin/devin-session-tools),
[OpenHands trajectory visualizer](https://github.com/OpenHands/trajectory-visualizer).

Review: [ChatGPT memory FAQ](https://help.openai.com/en/articles/8590148-memory-faq),
[Claude memory](https://support.claude.com/en/articles/11817273),
[Windsurf memories](https://docs.devin.ai/windsurf/plugins/cascade/memories.md),
[ByteRover review](https://docs.byterover.dev/review/overview.md),
[Linear Triage Intelligence](https://linear.app/docs/triage-intelligence),
[GitHub suggested changes](https://docs.github.com/en/pull-requests/collaborating-with-pull-requests/reviewing-changes-in-pull-requests/incorporating-feedback-in-your-pull-request).
Cursor memories was checked only from a third-party guide
([localskills](https://localskills.sh/blog/cursor-memories-guide)), and OpenMemory only from a
[mem0 blog post](https://mem0.ai/blog/how-to-make-your-clients-more-context-aware-with-openmemory-mcp).
