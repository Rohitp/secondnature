# secondnature: December redesign, design handoff

Design for secondnature (command `muninn`), made from the brief `claude-design-prompt-2026-12.md` (18 Dec 2026) and two review rounds. Build the UI from this folder. Each screen is one HTML file you can read as text.

Read in this order:

1. This page: structure, the design system, how the files work.
2. `SCREENS.md`: every screen, what it's for, its sections, states and actions, in order of the user's day.
3. `words.md`: the words the UI uses, and the one-sentence explanation for each muninn word.
4. `animations.md`: every motion. There are few.
5. `assets.md`: icons, marks and fonts. Nothing new to draw.
6. `Notes.dc.html`: decisions, what changed from Tracehare's rules and why, and open questions.
7. `screenshots/`: the rendered screens, desktop, dark, high contrast and phone.

## Structure

One product, no Lite/Full switch. The nav, in order:

| Item | What it is | Flag |
|---|---|---|
| Home | The one next step | |
| Agents | The board: by agent or by task; a run opens from it | "1 waiting for you" |
| Review | Suggestions to keep, best first, at most 5 | the count, only above 0 |
| Lessons | What agents are told, grouped by how, with "did it work" | |
| Branches | Read-only plans, and worktrees | |
| Connections (foot) | Each tool, and who writes muninn's notes | "Claude signed out" when broken |
| Settings (foot) | Budget, repos, privacy | |

Ask is the top-bar box and ⌘K, and has its own page. It is not in the nav.

Home's next step, in order of priority: an agent waiting for you, then suggestions to review, then "Nothing needs you". Something broken shows as the full notice on Home and Connections and as one line on every other page.

## The design system

Tracehare's, as is: `agent-workbench/design/system/` (`tokens.css`, `components/bundle.css`, `components/bundle.js`, `fonts/`). Load order in each screen: `tokens.css`, `bundle.css`, `bundle.js`, then `parts/sn.css`.

- Real Tracehare components are mounted where they fit. In the source they look like `<x-import component-from-global-scope="Tracehare.Button" variant="main">`. Map each one to `<Tracehare.Button variant="main">`. Used: Button, Tag, Callout, AiLabel, EmptyState, FactStrip, Segmented, CopyButton, ResultStrip, SettingsNav, SettingRow, Switch.
- Layout and text use Tracehare classes (`th-btn`, `th-link`, `th-cap`, `th-h1`, `th-kbd`, `th-mono`) and the `sn-` classes in `parts/sn.css`. `sn.css` is the only new stylesheet, and every new part is listed in `Notes.dc.html`.
- Themes: `data-theme` = `light`, `dark` or `contrast` on the root. Every screen works in all three.
- Narrow layout: the root has `container-type: inline-size`. Under 900 px of width the side nav becomes a wrapping bar on top, rows stack, and the full notice shrinks to one line with "Fix it".

## How the files work

- `screens/*.dc.html`: one file per screen. `Main.dc.html` is Home. Markup sits inside `<x-dc>`. `{{name}}` is a value from the script at the bottom, `<sc-if value="{{x}}">` shows a part when x is true, `<sc-for list="{{xs}}" as="x">` repeats it, and `<dc-import name="Nav">` mounts `parts/Nav.dc.html`.
- Each screen's states (loading, empty, error, signed out and so on) live in its script, switched by the floating "Prototype only" panel (`parts/Proto.dc.html`). Drop that panel in the build. It takes no layout space, so nothing moves.
- `flows/` are the five storyboards (A to E): real screens, scaled, in the right state. `looks/` wraps screens in dark, high contrast and phone width. Neither needs building.
- `canvas.json` is the canvas layout and can be ignored.
- The live canvas, with comments, is in Claude: "secondnature, December redesign".

## Demo data

From the brief, kept the same on every screen. Repos shop-api (`main`, `feat/refunds`) and web-app. 212 past sessions: Claude Code 180, Codex 20, Cursor 12. A run going now on `feat/refunds` (41 min, about $6.20): coordinator and builder in Claude Code, reviewer in Codex, a fixer waiting for you, and qa as the builder's subagent. Yesterday's run there took 74 min, cost about $11.40, and was sent back once ("missing test for limit = 0"). Claude login expired 18 Dec, 14:02. Codex hooks were approved 4 Dec.
