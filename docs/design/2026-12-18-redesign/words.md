# Words

Use these words everywhere, in the UI, docs and messages. The explanation is the one sentence a PlainWord opens: pressed, never hovered, written once and shown the same way everywhere.

## Muninn words (PlainWord)

| Word | Explanation |
|---|---|
| every session | Told at the start of each session, before the agent does anything. Up to 10 per repo and 5 shared by every repo, so the start stays short. |
| when a word comes up | Told only when you or the agent use one of the lesson's words, such as "push". |
| only when searched | Never told on its own. Agents find it when they ask muninn, and Ask uses it in answers. |
| as a setting or a file | muninn changes the tool's settings, CLAUDE.md or AGENTS.md, so the tool follows it without being told. |
| subagent | An agent another agent started for one small job. It ends when the job is done. |
| sent back | A reviewer returned work to the agent that made it, with a reason, instead of approving it. |
| claim | An agent marks a task as its own, so no other agent starts it. The mark lasts 30 min unless the agent posts a note. |
| added by an agent | An agent saved this from something you said. It's told to agents now; check it, edit it or remove it. |
| decision | Something agents on this branch must know, recorded by an agent. Later agents on the branch are told it when they start. |

## Other words

| Use | Not |
|---|---|
| told your agents | delivered, injected |
| keep / don't keep | accept, reject, approve |
| update the kept lesson | merge, add to that lesson |
| the problem came back | regressed, failed |
| stopped it | passed, works |
| can't tell yet (and why) | unknown score, 0 |
| run | trace, session (a run can hold many sessions) |
| role | agent type |
| waiting for you | blocked, needs input, needs you |
| worktree, branch | workspace |
| the agent got this wrong | that was wrong, mark wrong |
| AI-written | generated, auto |

## Copy rules (from Tracehare)

- Say it once and stop. No reassurance, no filler sentence after the fact.
- Every number says what it counts.
- Buttons are a verb and its object.
- Unknown is unknown, with the reason.
- Something broken: what, since when, and the fix, as a command when it is one.
