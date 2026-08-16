# Chat view session tabs (main workbench)

**Date:** 2026-08-15  
**Status:** Reworked — Chat view, not Agents window  
**Scope:** `src/vs/workbench/contrib/chat/browser/widgetHosts/viewPane`

## Problem

In the regular Chat view, agent sessions appear in a **side-by-side** list that consumes horizontal space. Users want that space back and want sessions as **tabs at the top** of the Chat pane.

## Goals

1. Permanently disable Chat view **side-by-side** sessions listing.
2. Show non-archived sessions as a compact **tab strip** above the chat content.
3. Keep stacked empty-state sessions list for new-chat discovery when the widget is empty.

## Non-goals

- Agents window (`src/vs/sessions`) layout changes
- Pinning / drag-reorder of tabs
- Removing the sessions list entirely from the empty-state stacked UI

## Approach

- Force `AgentSessionsViewerOrientation.Stacked` in `ChatViewPane.layoutSessionsControl`.
- Default `chat.viewSessions.orientation` to `stacked`.
- Add `ChatSessionTabsBar` in the chat controls container (above title/widget).

Visual companion mockups from the original brainstorm live in `docs/superpowers/brainstorm/` (not `.superpowers/`).
