# Critique

Walk this against the **after** screenshot (and the live UI). Fail any item → fix → screenshot again.

## 30-second squint

- [ ] One place the eye lands (current session / current work), not a tie
- [ ] Chrome is quieter than content
- [ ] Nothing looks accidentally different from its siblings
- [ ] You would not apologize for this screenshot in a design review

## Alignment and rhythm

- [ ] Shared height with siblings in the same bar
- [ ] Text baseline matches adjacent icons / actions
- [ ] Left/right inset matches the pane family (title, content, or toolbar — one choice)
- [ ] Gaps on a 2/4/6/8/12/16 rhythm; no orphan 5px / 7px / 9px
- [ ] Active indicator is on an edge, not floating
- [ ] Optical center of glyphs, not bounding-box center (especially + and ×)

## States (check the ones that exist)

- [ ] Rest: quiet, no unearned fill/border
- [ ] Hover: whisper, reversible
- [ ] Active/current: identity without shouting
- [ ] Focus-visible: keyboard only, theme focus color
- [ ] Many items: overflow ellipsizes or scrolls; no clipped words
- [ ] One item / empty: still balanced, not a lonely control in a void
- [ ] Long label: ellipsis + hover shows full title
- [ ] Narrow pane: bar doesn't wrap into a second chrome row
- [ ] Running / error (if applicable): glanceable, not a colored brick

## Coding-agent moment

- [ ] You can tell which session is current in under 200ms
- [ ] Starting a new session is obvious and not heavier than switching
- [ ] Nothing in this chrome competes with the prompt or the transcript
- [ ] Status of the agent (idle / running / error) is understandable without reading a paragraph

## Belonging

- [ ] Same family as the nearest cousin (editor tabs, pane header actions, toolbars)
- [ ] Same icon size language (don't mix 12 and 16 in one bar without rank)
- [ ] Hover/focus/active feel like the rest of the workbench, not a mini-app

## Interaction honesty

- [ ] Every clickable has a keyboard path
- [ ] Icon-only controls have an accessible name
- [ ] No mouse-only close or switch
- [ ] Tooltips on truncated text

## Before / after test

Put the two screenshots side by side. After you have used them in the critique (and shown them if needed), **delete the PNGs**.

- [ ] The after is calmer *or* clearer (ideally both). If it's only louder, you failed.
- [ ] The user's symptom is gone **and** the bar looks like one piece of software
- [ ] You did not "fix" alignment by adding chrome
