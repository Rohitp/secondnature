# Motion

Tracehare's motion rules apply: short, no bounce, words change at once, and nothing moves for decoration. Its ids live in `agent-workbench/design/system/animations.md`. secondnature adds nothing new beyond the busy line.

| Where | Motion | Spec |
|---|---|---|
| Live agent, live run head | Busy line: an orange stretch running along a 28 px track, looping only while the agent works | Tracehare's busy stripe, 1600 ms linear. With reduced motion it's a still full bar. |
| Toasts (sent, kept, undo) | Appear in place, under the action | `M-mark` (amber tint that fades, 450 ms) |
| A row that changed (live lists) | Tint that fades | `M-mark` |
| PlainWord box, folded notes and threads, folded waits | Open at once | none |
| Review: next card | The faded card underneath becomes the card in focus | at once; reduced motion is the same |
| Nav flags and counts | Change in place | `M-mark` on change |
| Buttons, links, rows | Hover and press | Tracehare `M-hover`, `M-press` |

Nothing animates on page load. Every state reads with motion off.
