# Agent surfaces

Patterns for this product. Use when the pointed-at feature is one of these.

## Session tabs

**Job:** Know which conversation you're in, switch, start another, glance what's running. Tabs are a map, not the work.

**Lead:** The active session's name. The transcript below is the real product — tabs must not compete with it.

**Family:** Editor tabs and pane header toolbars. Match their height language and quiet-at-rest chrome. Do not invent browser-pill tabs if the workbench uses a flatter strip.

**Craft rules:**

- One row. Shared height for every tab and the new-session control.
- New-session is a sibling in the row, optically centered, not a different-sized button glued to the end.
- Inactive tabs recede (quieter foreground). Active is weight/contrast, not a loud fill.
- Untitled sessions look untitled (softer), named sessions look named.
- Running: a tiny status on the tab, not a whole-tab color.
- Many sessions: horizontal overflow with ellipsis per title; the strip may scroll. Never wrap.
- Close (if any) is hover-revealed on inactive tabs, always available on the active tab, always keyboard-reachable.

**Symptom → likely real problem:**

| They say | Often actually |
|----------|----------------|
| "alignment" | Tab height ≠ + button height, or text baseline ≠ glyph center, or inset ≠ pane content inset |
| "tabs look ugly" | Every tab has a fill, so none of them recede; active can't win |
| "can't tell which is selected" | Active and hover are the same treatment |
| "cramped" | Mixed gaps, or the bar is competing with a title row that should merge/share inset |

## Chat transcript

**Job:** Read a conversation with a colleague who can edit your repo. Scan, trust, steer.

**Lead:** The current turn — user prompt and agent reply. Tool noise supports; it must not equal the reply.

**Craft rules:**

- User vs agent is distinguishable without colored speech bubbles that dominate the pane.
- Tool calls collapse: name in human language ("Searched the repo"), detail on expand.
- Streaming feels like typing, not like a progress bar over an empty void.
- Don't put a card around every message unless the rest of the product already does.
- Code and diffs in the transcript should look like *code*, not like chat garnish.

## Composer (the prompt)

**Job:** Stay in flow. Type, attach, send, stop. This is the most-used control in the product.

**Lead:** The text being written.

**Craft rules:**

- The input is obviously the input (focus, caret) without a heavy frame.
- Send / Stop swap in the same slot so the corner doesn't jump.
- Secondary actions (attach, model, mode) are quieter than Send.
- Growing the input grows into the transcript, not into session tabs.
- Disabled Send when empty is fine; a loud disabled button is not.

## Tool calls, terminals, diffs

**Job:** Trust. See what the agent did, judge it, undo or continue.

**Lead:** The change itself (diff hunk, command output), not the chrome around the tool.

**Craft rules:**

- File paths and commands should be selectable and copyable.
- Running vs done vs error is a status, not a skin on the whole block.
- Diffs: standard added/removed language. Don't invent a new diff aesthetic.
- Destructive or surprising actions need a calmer, clearer confirmation — not a scary modal for routine edits the user already expected.

## Empty and first-run

**Job:** The next action is obvious in one glance.

- One sentence + one primary action ("New chat").
- No feature tour copy. No gradient hero.
- If sessions exist but this pane is empty, that's a different empty (pick a session) than zero-sessions-ever.

## Agent status

Idle, thinking, running a tool, waiting for you, failed.

- Status belongs near the work (composer or the in-flight turn), not only in a distant tab badge.
- Prefer a short verb phrase over a generic spinner.
- Stop must be as easy as Send.

## Which window

- Session tabs in the Chat side panel → main workbench.
- Agents window sessions list / titlebar → `--agents`.
- Do not "verify" a Chat-panel fix by screenshotting the Agents window (or the reverse).
