# Screens

Every screen has the side nav (`parts/Nav.dc.html`) and the top bar (`parts/Top.dc.html`). The top bar holds the Ask box (⌘K) and, when something is broken, the notice. At most one solid button per screen. Each screen's states are listed with the state that shows first.

## Home (`screens/Main.dc.html`)

One next step, then three quiet sections.

- **Next step.** By priority:
  - **An agent waiting** (first): the fixer's question as the headline, two answers to pick from ("The fake provider in test/fakes", "Stripe's test mode"), a box for your own answer, and "Send to the fixer". After sending, the next step becomes the suggestions, with "Sent to the fixer at 19:58. It read it 4 s later and is working again." Under it: "After that: 4 suggestions to review, about a minute."
  - **Suggestions waiting**: "4 suggestions to review." and "Review the suggestions".
  - **Nothing to review**: "Nothing needs you." and no button.
  - **First run**: "Across 212 sessions you told your agents the same 6 things more than once." with "Keep the first lessons", plus what was read, per tool. The other sections are hidden.
  - **Loading**: blocks in the shape of the content.
- **Agents right now**: one row for the live run, with a "1 waiting for you" tag. It opens Agents.
- **Recent sessions**: the last 3 sessions (role, what it did, tool, repo, how many lessons it was told). Each has "The agent got this wrong". That opens "What should it have done?" with "Send it to review", which puts the suggestion first in review and keeps the step as a case.
- **Did the lessons work**: one sentence: 21 kept, 14 stopped the problem, 1 came back, 6 can't tell yet.
- **Notice**: the full version, with "Copy the command", "Let Codex write the notes" and "What else still works" folded.

## Review (`screens/Review.dc.html`)

One card in focus, the next one faded underneath. "1 of 4" in the head. At most 5 at a time, best first; the rest wait uncounted.

1. **Edit to a kept lesson.**
   - **Lead sentence:** "This adds "and say where it appears on the page" to your lesson "Explain any tool, setting or label…", kept on 21 Nov."
   - **Tags:** "3 sessions said this. Shown as one suggestion." and AI-written.
   - **What, when, why:** "every session" is a PlainWord (see `words.md`).
   - **Before and after:** side by side, with the added part tinted and the word "Added".
   - **Buttons:** Update the kept lesson (K, main), Keep it as a separate lesson (S), Don't keep (D), Edit the words (E).
   - **Under the buttons**, one line on what each choice leaves behind.
   - **Where it came from:** evidence rows (date, tool, quote). New evidence carries a "New" tag; the 35 older questions are one row.
2. **New lesson**: when a word comes up ("test"), seen in 4 sessions, with "Can it be checked?".
3. **Change to a setting**: an ask-first rule shown as a before and after of `.claude/settings.local.json`, with "Add the rule".
4. **New lesson** that can't be checked, which says so.

- **Keys:** K, D, E, S and → (skip for now) work while the card has focus. Hide the key hints under 900 px.
- **After each choice:** a toast with Undo, then the next card.
- **Done:** "Nothing left to review." with what you did in one line.
- **States:** queue, done, loading.

## Agents (`screens/Board.dc.html`)

1. **Waiting for you**, always on top. The fixer's card: role, tool, "Waiting for you" tag, task, worktree and branch, what it changed, its question, two answers to pick from, your own answer, and "Send to the fixer" (main). After sending: "Sent at 19:58. The fixer read it 4 s later and is working again."
2. **Clash warning**: "The builder and the fixer both changed src/refunds/limits.ts." It says the builder's change is committed, the fixer's isn't, and merging both may clash. Action: "Ask the coordinator to merge the builder's first", then "Sent. The coordinator will merge the builder's change, then the fixer's."
3. **By agent | By task** (Segmented), with one line saying what the view shows.
   - **By agent**: the team as a tree. Ruled lines show who started whom. Each card shows role, tool, state in plain words (Working, Waiting for the reviewer, Done), task, worktree and branch, what it changed, latest note with its age, and "Working 41 min" etc. The waiting fixer shows in the tree as one quiet line pointing up. Then "What agents asked muninn, last hour" in plain sentences.
   - **By task**: Claim ran out (with "Claim" as a PlainWord and "Nothing to do: the coordinator hands these on"), In progress (1 of them waiting for you, pointing up), Not claimed yet, Done today. Each task shows title, who holds it, when it was claimed, its worktree, a state on the right, and its notes folded as a thread.
4. **Last day**: finished runs, each starting with its time ("Yesterday 15:10 · shop-api · feat/refunds…").

- **States:** agents working, nothing running (one calm line), no runs yet (EmptyState with the command), loading.

## A run (`screens/Run.dc.html`)

- **Head:** one sentence: "Coordinator, builder and reviewer worked 74 min on feat/refunds. The reviewer sent work back once. About $11.40." Under it, a quiet "Open step by step in Tracehare" (see open questions).
- **FactStrip**: started, took, cost, tokens, agents. Under it, one line on what the tokens count.
- **What went wrong**: the send-back, with "Suggest a lesson for builders". Also "No fixes after approval. No corrections from you."
- **Who worked when**: one lane per role in time. Working is an ink bar, waiting a dotted line, fixing after a send-back orange, a send-back an orange tick, a subagent indigo. A key is underneath.
- **What muninn told each agent**: a table of agent, what it was told, when, and "Did it help?" in words ("Can't tell. Nothing needed explaining in this run.").
- **Builder, step by step**: steps grouped ("Ran pnpm test --run 6 times, 5 failed…") with long waits folded ("Waited 8 min for the reviewer. Show"). "The agent got this wrong" sits on a step.
- **What agents asked muninn**, in plain sentences.
- **States:** finished, still going (the same page, with the head in the present tense), loading.

## Lessons (`screens/Lessons.dc.html`)

- **Head:** "You kept 21. 14 stopped the problem they were kept for. 1 came back once. For 6, muninn can't tell yet…"
- **Groups by how the lesson is told:** Every session · 9, When a word comes up · 8, Only when searched · 3, As a setting or a file · 1. Each group name is a PlainWord; the every-session one explains the budget (10 per repo, 5 shared by every repo).
- **Each lesson row:**
  - the words;
  - "Why: …" with a number;
  - scope and when it was kept;
  - tool marks with names;
  - on the right, the result: "Came back once" (amber tag), "Stopped it" or "Can't tell yet" (plain words), plus one sentence.
- **A pending edit** shows in the lesson's why line: "1 suggested edit waits in Review."
- **States:** lessons kept, none kept yet (EmptyState with "Keep the first lessons"), loading.

## A lesson (`screens/Lesson.dc.html`)

- **Head:** the words (AI-written), "Edit the words", "Stop telling agents".
- **Pending state:** the old words, plus "1 suggested edit waits: add … Review it".
- **Why it exists**: one sentence with a number and a quote.
- **When it's told**: in words, with "Change when it's told".
- **Did it work?**
  - One sentence.
  - A ResultStrip: one mark per session it was told in.
  - A key under the strip.
  - A table per tool: told in, came back, how it's told. Cursor shows "Unknown" with "Why".
- **Changes**: the edit history ("18 Dec: Updated with what you said in Codex on 25 Nov. Added …").
- **Where it came from**: evidence rows.
- **States:** edit waiting, after the update, can't tell yet, loading.

## Branches (`screens/Branches.dc.html`)

- **Branches table**: branch and repo (with "3 worktrees off this branch"), goal, and last note.
- **Worktrees · 4, plus main checkouts**: a table of worktree, branch, agent, what it changed (naming a file changed in two worktrees) and how far behind main. Each worktree has its own branch off the work branch; the reviewer's worktree has no branch and sits at the builder's last commit.
- **Leftover worktree callout**: what was left, why it may be stale, and the command to remove it, with "Copy the command".
- **States:** branches, no plans yet, loading.

## A branch (`screens/Branch.dc.html`)

- **The plan, read-only**: goal, where it stands, next, decisions. Each part says which agent wrote it and when. "Only agents change this plan. To change it, tell an agent."
- **Side**: runs on this branch (now, and yesterday) and the PLAN.md note.
- **States:** plan, loading.

## Ask (`screens/Ask.dc.html`)

- **Question box** with "Ask" (main) and two suggested questions.
- **Answer**: AI-written, sentences with numbered sources (runs, sessions, settings), and a line counted from the records.
- **States:**
  - **Answer**.
  - **Thinking**: what it's reading.
  - **Can't answer**: EmptyState that says what was searched.
  - **No AI to write**: Callout explaining that search still works, with matching items listed.

## Connections (`screens/Connections.dc.html`)

1. **Who writes muninn's notes and lessons**, first because it's what is broken.
   - Claude and Codex side by side: state ("Signed out" in red, or "Writes now"), calls this month, plan and API-price cost.
   - "Switch writing to Codex" (main). After switching: "Codex writes from now on. The 3 sessions missed since 14:02 are being caught up."
2. **Your tools**: one row per tool, with how it's told, whether that works, and one fix.
   - Claude Code: Working.
   - Codex: Working, with the gap from 26 Nov to 4 Dec.
   - Cursor: "Partly" (amber), with "Copy the fix".
   - Antigravity: Not set up, with "Copy the setup command".

- **States:** Claude signed out, Codex not connected (the Codex row in red tint, with "In Codex, open Settings → Hooks and approve muninn's entries." and "Check again"), loading.

## Settings (`screens/Settings.dc.html`)

- **Layout:** SettingsNav on the left, SettingRows on the right.
- **Lessons:** the every-session budget per repo and for every repo (Segmented); suggestions at a time (read-only); lessons you didn't keep block look-alikes (read-only).
- **Repos muninn reads:** a Switch for each repo.
- **Privacy:** read-only.

## Not to build

`parts/Proto.dc.html`, `flows/`, `looks/` and `canvas.json` are for design review only.
