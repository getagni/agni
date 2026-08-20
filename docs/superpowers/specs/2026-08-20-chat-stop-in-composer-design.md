# Restore chat Stop in the composer

**Date:** 2026-08-20  
**Status:** Approved design  
**Scope:** Workbench Chat + Agents composer execute toolbar

## Problem

The simplified composer hid `MenuId.ChatExecute` (inline `display: none` plus CSS). `workbench.action.chat.cancel` is still registered with the stop-circle icon and still cancels via Cmd/Ctrl+Escape, but there is no visible Stop while a turn is streaming.

## Goals

1. Show the existing Cancel / stop-circle in the composer while a request is active (`ChatContextKeys.hasActiveRequest`).
2. Hide that toolbar again when idle so the simplified composer stays quiet.
3. Do not restore Send in the execute toolbar. Enter still submits.
4. If other `ChatExecute` items appear next to Stop during a turn, keep them hidden.

## Non-goals

- Pause / resume of the same turn
- A larger Stop above the input
- Restoring the Send button, Voice, Queue, or Continue Chat chrome in the execute toolbar
- Changing cancel semantics (`chatService.cancelCurrentRequestForSession`)

## Approach

Reuse `CancelAction`. Do not add a new command.

Show `.chat-execute-toolbar` only while a stop-circle is present (active request). Keep Send’s `ChatExecute` `when` as `ContextKeyExpr.false()`. Gate other `ChatExecute` items so they do not appear beside Stop.

## Files

- `src/vs/workbench/contrib/chat/browser/widget/input/chatInputPart.ts` — stop unconditionally hiding the execute toolbar
- `src/vs/workbench/contrib/chat/browser/widget/input/chatExecuteToolbarVisibility.ts` — idle vs active display
- `src/vs/workbench/contrib/chat/browser/widget/media/chat.css` — hide the toolbar unless it contains the stop-circle
- `src/vs/workbench/contrib/chat/browser/widget/chatWidget.ts` — keep `hasActiveRequest` / `requestInProgress` in sync with the model (Cancel's `when` clause)
- `src/vs/workbench/contrib/chat/browser/actions/chatExecuteActions.ts` — Cancel stays on `ChatExecute` when `hasActiveRequest`; Agent Send stays off `ChatExecute`
- Sibling `ChatExecute` `when` clauses so Voice / Queue / Continue Chat do not appear beside Stop

## Testing

- Unit: Cancel’s `ChatExecute` item is visible iff `hasActiveRequest`
- Unit: toolbar display helper is `'none'` when idle and shown when active
- Launch Chat, start a streaming turn, click Stop, confirm the request cancels and Stop disappears
