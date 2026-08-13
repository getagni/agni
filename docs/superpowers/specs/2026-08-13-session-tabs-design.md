# Session tabs (no side-by-side panes)

**Date:** 2026-08-13  
**Status:** Approved for planning  
**Scope:** Agents window (`src/vs/sessions`)

## Problem

Users think in terms of **agent sessions**, not nested chats-within-sessions. Today the Agents window can show multiple sessions **side by side** in a horizontal grid, and can also show an in-session **chat** tab strip. That is confusing: there are often no clear “tabs at the top,” and the horizontal multi-session layout is not what users want.

## Goals

1. Show **open sessions as browser-like tabs** at the top of the chat pane.
2. **Permanently disable** horizontal / side-by-side listing of sessions (always one full-width session pane).
3. **Hide** the in-session chat tab strip so one session = one conversation in the UI.
4. Keep the **sidebar** for history/search; **tabs are primary** for day-to-day switching among open sessions.

## Non-goals (YAGNI)

- Pinning / sticky UX in the tab strip
- Drag-reorder of tabs
- Rich tab indicators beyond what is already trivial to reuse
- Deleting multi-chat / subagent APIs under the hood
- Fully removing the multi-slot grid implementation (unreachable is enough for v1)
- Redesigning the sessions sidebar

## Approach

**Constrain the existing visibility model** rather than rewriting the sessions part:

- Keep `VisibleSessions` as the ordered **open set** + active session.
- Force `SessionsPart` to always render **one** `SessionView` bound to the **active** session.
- Add a **session tab strip** at the top of `SessionsPart` bound to `visibleSessions`.
- Hide `ChatCompositeBar` (or force `shouldShowChatTabs` false / unmount) and always present **`mainChat`**.
- Retarget split entry points (`insertAt` left/right, drop-to-split, open-beside) to **open or focus a tab** (append if needed; ignore side for layout), never a second pane.

## UX

| Action | Result |
|--------|--------|
| Click tab | Activate that session |
| Close tab | Remove from open set; session remains in sidebar history |
| New (`+`) | Start a **new session** (not a peer chat) |
| Click sidebar session | Open/focus its tab |
| Switch among open sessions | Prefer tabs |

- Exactly one session’s content is visible (full width).
- No side-by-side panes.
- No in-session chat tabs / Conversations strip / “New Chat” inside a session from that chrome.

## Architecture

### Components

1. **`SessionTabsBar`** (new, reusing existing composite-bar styling patterns where helpful)  
   Hosted at the top of `SessionsPart`. One tab per **real** open session in `visibleSessions` (skip `undefined` empty slots). Close on each tab + a trailing **New** control. The empty/new-session slot is **not** rendered as a tab; New starts the existing new-session path and focuses that content in the single pane.

2. **`SessionsPart`**  
   Always a single slot. Bind the **active** session into that slot when set; when active is `undefined` (including after closing the last open tab), show the existing new-session / empty placeholder UI. Never grow the grid for multiple visible sessions.

3. **`VisibleSessions` / `ISessionsService`**  
   Unchanged role for open set, active, close/remove, and persistence. Tab close uses existing remove APIs (including fallback when the last tab closes); activate uses existing set-active.

4. **`ChatCompositeBar`**  
   Not shown. When presenting a session, always bind/show **`mainChat`** (force active chat onto the main chat if needed) so hiding the strip cannot leave the user stuck on a peer/subagent chat with no switcher.

5. **Split / DnD / open-beside callers**  
   Retarget to **open or focus** in the open set without creating a second pane. Ignore left/right split placement for layout; if the session is not already open, append it to the open set and activate (or focus-only when opening in background). Maximize-in-grid UI hidden or no-op.

### Data flow

```
Sidebar open  → visibility open set + active → tabs update → SessionView.openSession(active)
Tab click     → set active only             → SessionView rebinds
Tab close     → remove from open set        → fallback active (existing removeMany behavior)
New           → new / empty session path    → as today, surfaced from tab strip
```

### Persistence

Reuse existing open-set / active persistence so reload restores open sessions as tabs. No new persistence scheme. Sticky may remain in the model but is unused by the new UI.

## Testing

- `SessionsPart` never creates more than one content slot.
- Tab activate / close / new session behave as above.
- In-session chat tab strip is not shown.
- Split / open-beside / drop paths do not create a second pane.

## Success criteria

- User can open multiple sessions and switch via top tabs only (one pane).
- No horizontal multi-session layout is reachable from normal UI.
- No nested chat tabs appear; sessions feel like the only unit.
