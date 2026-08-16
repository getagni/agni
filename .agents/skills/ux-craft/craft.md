# Craft

Taste for a coding agent people live in all day. Read this in step 3 of `SKILL.md`.

## North star

Working with this agent should feel like the best teammate you've had: present, clear, fast, never in the way. Every control either **helps you think**, **helps you act**, or **gets out of the way**.

If it does none of those, delete it.

## What "world-class" feels like here

This is a professional tool, not a consumer toy and not an enterprise dashboard.

| Quality | In practice |
|---------|-------------|
| **Clear** | You always know what the agent is doing, which session you're in, and what happens if you click. |
| **In control** | Stop, steer, undo, switch sessions — always obvious, always keyboard-reachable. |
| **Quiet** | Chrome is almost invisible at rest. Content (prompt, reply, diff, terminal) is the UI. |
| **Fast** | Local interactions are instant. Waiting is honest (status, streaming), never a spinner-for-its-own-sake. |
| **Kind** | Language is human and specific. Errors are recoverable. Empty states teach the next action. |
| **Dense** | Comfortable for experts. Padding is earned. Do not blow things out to "breathe" like a marketing site. |
| **One family** | Same heights, same icon sizes, same quiet hover, same focus treatment as the rest of the workbench. |

## Hierarchy

One thing leads. Everything else supports.

- **Lead:** current work — the message being written, the diff being reviewed, the session you're in.
- **Support:** session tabs, titles, secondary actions, metadata, timestamps.
- **Recede:** borders, backgrounds, icons next to labels, decorative separators.

Tests:

- Squint. Is there a single place the eye lands?
- At rest, is anything filled, bordered, or colored that hasn't earned it?
- If you removed the loudest chrome, would the user lose an actual ability — or only a sticker?

Selected is **identity**, not **highlight**. Prefer weight, contrast of type, a thin indicator, or a slightly stronger foreground — not a pill that looks like a button on every tab.

## Optical alignment

Computers align boxes. Designers align what the eye sees.

- **Shared row height** for siblings in a bar (tabs, + button, trailing actions). Mixed 22/24/28 in one row always looks accidental.
- **Text baseline** with adjacent glyphs. Icon buttons often need optical padding (the glyph is not centered in its viewBox).
- **Edge rhythm** from the pane: the first tab's left edge should feel like the content's left edge, or like the titlebar's inset — pick one family and commit.
- **Gap rhythm** from a small even scale (2 / 4 / 6 / 8 / 12 / 16). Off-scale gaps (5, 7, 9, 14) read as a mistake.
- **Active indicator** sits on a real edge (bottom of the bar, or the tab's own bottom), not floating inside padding.

When something "looks 2px off," it is usually a **baseline or height mismatch**, not a missing margin.

## Density and space

Space groups. It is not decoration.

- Tight inside a control (icon-to-label). Looser between controls. Loosest between groups.
- A bar that is taller than its controls is wasting the conversation.
- A bar whose controls touch the pane edge feels cheap. Inset once, on-scale, matching nearby pane headers.
- Never add a second row of chrome to solve overflow. Ellipsize, scroll the strip, or collapse — don't grow the chrome.

## Type and labels

- Prefer a **word** to a mystery glyph. Icon-only is for universal actions (close, add, search) or true space scarcity.
- Sentence case in running UI copy. Title case for command palette / menu items where the product already does.
- One size in a bar. Do not mix 11 and 13 in the same row unless one is explicitly metadata.
- Untitled / placeholder sessions should look unfinished (softer, italic or quieter), not like a chosen name.

## Color and emphasis

Color is meaning, not makeup.

- One accent, used for *the* current thing or *the* destructive thing — not both, not on every tab.
- Hover is a whisper (slightly stronger fg, or a faint fill). Active is a step above hover, not a different material.
- Status (running, error, done) should be glanceable without turning the bar into a Christmas tree. A small glyph or quiet spinner beats a colored fill on the whole tab.
- If a background exists only to "make it look like a tab," try without it. Empty space and type weight often suffice.

## Motion

If you cannot say what the motion *does*, cut it.

Allowed jobs: keep your place (session switch), confirm (sent, copied), explain arrival of a panel.

Rules: short, subtle, interruptible, `prefers-reduced-motion: reduce` → no motion. No bounce. No elastic. No decorative fade on every hover.

## Interaction

- Hover is preview, not the only way to discover an action. Close / extra actions may reveal on hover **and** must be available from keyboard / context menu.
- Focus is for keyboard. `:focus-visible`, not `:focus` on click.
- Click targets in a dense bar still need to be hittable (height of the row, not the glyph).
- Overflow: ellipsis + tooltip with the full title. Never clip mid-glyph without ellipsis.
- Escape dismisses overlays and returns focus.

## Copy

The UI should read like a calm person.

- Buttons are verbs: "New chat", "Stop", "Undo".
- Empty states: one sentence of context + one action. Not a manifesto.
- Errors: what happened, what to do. Not stack traces in the chrome.
- Agent status: "Editing src/foo.ts" beats "Running tool". Human language for tools.

## Anti-slop (AI-generated UI)

Do not ship any of these:

- Drop shadows, glass, gradients, glow, or "cards" around chrome that the rest of the workbench does not use
- Random corner radii that don't match sibling controls
- Pill tabs in a product that uses rectangular / underline tabs (or the reverse) without a reason
- Extra icons on every tab
- Badge + spinner + color fill + bold all at once
- Marketing empty states ("Welcome to the future of coding")
- Huge hit areas and huge type that waste a developer tool
- Fake skeleton theater that lasts longer than the real load
