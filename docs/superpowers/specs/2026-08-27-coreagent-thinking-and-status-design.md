# Core Agent thinking UI and between-tool status

**Date:** 2026-08-27  
**Status:** Approved for implementation (follow-up to silent-tool-loop analysis)  
**Scope:** Surface native reasoning as chat thinking parts, and show the model’s between-tool text instead of “Working…”  
**Supersedes (in part):** “tool-turn text stays buffered as Working…” and “do not stream chain-of-thought” in `2026-08-22-mission-stall-recovery-design.md` and `2026-08-19-mission-driven-core-agent-design.md`

## Problem

Core Agent already has a chat thinking widget (`kind: 'thinking'`). The harness never emits it. On a tool turn, any `content` the model writes is discarded and replaced with “Working…”. Native `reasoning` / `reasoning_content` is not parsed on SSE deltas.

Codex and Claude Code skip think-every-N the same way we do, but they show native reasoning and short between-tool status.

## Decision

Keep stall think-every-N as a non-goal. Change **display**:

1. **Native reasoning → thinking widget.** Parse string `reasoning_content` and `reasoning` on Chat Completions messages and deltas. Stream `{ type: 'thinking' }` from the SSE adapter. The harness emits `progress({ kind: 'thinking', id, value })` as deltas arrive, with a stable id per inference. After the thinking stream ends, emit an empty thinking value so duration finalizes. Do not put reasoning in outbound OpenAI message history (UI-only).
2. **Between-tool text → markdown.** Stream `content` as `markdownContent` while it arrives, including on tool turns. Do not replace it with “Working…”. Cap the **visible** prefix at 80 words; keep the full string in model history.
3. **Prompt.** Ask for a short user-visible status on tool turns (≤50 words). Do not tell the model that the UI hides narration. Native CoT stays out of markdown.

## Non-goals

- Think-every-N or a think tool
- Synthetic heartbeats from the evidence ledger
- Provider-specific thinking APIs beyond Chat Completions string `reasoning` / `reasoning_content`
- Sending reasoning back on subsequent requests

## Testing

- Parser: message and delta `reasoning_content` / `reasoning` do not leak into `text`.
- SSE: thinking parts yield incrementally.
- Harness: tool turn with text emits `markdownContent`, never “Working…”; thinking parts emit `kind: 'thinking'`; over-cap text is truncated in progress only.
- Prompt snapshot / section: no “UI shows tool progress separately” hide-narration line.

## Related

- Chat renderer already merges consecutive thinking/markdown (`chatModel.ts`).
- AgentHost Claude/Codex already map `thinking_delta` / reasoning summaries to `ChatReasoning` → `kind: 'thinking'`.
