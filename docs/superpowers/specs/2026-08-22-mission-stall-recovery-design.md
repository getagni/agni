# Mission Stall Recovery

**Date:** 2026-08-22  
**Status:** Approved design; not yet implemented  
**Scope:** Replace Core Agent’s “mission budget exhausted” hard stop with stall → think → ask, plus a high turn-window that asks instead of dying  
**Branch / worktree:** `mission-stall-recovery` at `.worktrees/mission-stall-recovery`  
**Supersedes (in part):** stall, soft budget, hard cap, and `budget_exhausted` UX in `docs/superpowers/specs/2026-08-19-mission-driven-core-agent-design.md`

## Problem

Users keep seeing “Stopped because the mission budget was exhausted.” That string is a loop safety cap, not a completion strategy, and it is the wrong end state.

What actually happens today:

- Happy path is still verified `task_complete`. The 80-turn **hard cap** fires before that on long or busy runs and always uses the budget sentence.
- Soft progress budget (24 duplicate results) is dead: stall-at-9 stops first with a different sentence.
- `CoreAgentStallDetector` already computes duplicate hashes, A/B loops, and “same successful call 3×,” but `record()`’s return value is ignored. The harness only reads `mission.shouldEscalateStall()`.
- “Progress” is a novelty hash. Unique greps, unique reads, and edit-then-re-read all reset the stall counter, so a model that is not getting anywhere looks healthy until turn 80.

Codex and Claude Code do not use a default turn cap. They loop until the model emits a user-facing message (answer or question) or the user cancels. The real bound is context compaction. Claude Code’s `AskUserQuestion` is a hard pause for a decision the user must make, not a budget toast. Neither injects “think every N calls”; thinking is model-native or absent.

## Decision

Keep the single `CoreAgentHarness.run` loop and the mission controller. Change the **end of a stall**, not the architecture.

1. **Loop policy (A + B).** Agent mode keeps going until verified complete, `askQuestions` (user answers or skips), or the user cancels. Compaction stays the context bound. There is no lifetime turn cap. A **500-turn window** is a last-resort ask trigger, not a stop. “Continue” starts a new 500-turn window. Never show the budget sentence.
2. **Stall recovery (think once, then ask).** On the first stall in an episode, inject one think checkpoint on the next inference (tools still on). If stall continues after that think, force `askQuestions`. Do not auto-stop as `stuck`.
3. **No native thinking API** as the stall mechanism (GLM / OpenRouter often have none). No think-every-N-turns. Event-driven checkpoints only.

## Success criteria

- The strings “Stopped because the mission budget was exhausted.” and “Stopped after repeated no-progress tool calls.” never appear in chat.
- `budget_exhausted` is not listed in the mission prompt.
- Duplicate / alternating / same-success loops think once, then ask; they do not run to a cap toast.
- Unique-read thrash (many new hashes, no mutation, Agent, non-conversational, past Orient) thinks once, then asks.
- Hitting 500 turns in a window asks (Continue / change approach / stop), does not terminate the `run()`.
- Answering Continue resumes tools in the same `run()` with a fresh 500-turn window.
- Answering Stop ends the run as `blocked_user_input` only, never cancelled and never `budget_exhausted`.
- Autopilot / skipped questions do not kill the run; they are Continue (reset episode and window, no extra think).
- If the provider ignores `tool_choice`, the harness still presents the same `askQuestions` carousel.

## Target loop

```
User request
  → Orient / ground scope
  → Model chooses next bounded action
  → Record results and stall signals
      → episode-resetting progress (mutation, non-repeat verification, accepted complete, non-Stop ask answer) → continue, reset stall episode
      → unique hashes alone do not reset the episode (they only clear the duplicate-hash streak)
      → first stall this episode → think checkpoint on next inference
      → stall after that think → force askQuestions, wait
      → 500 turns in this window → same force askQuestions (Continue resets window)
      → completion requested → validate evidence as today
```

## Stall detection

Unify on `CoreAgentStallDetector`. The harness must use `record()`’s action. `mission.shouldEscalateStall()` and the 24-count soft budget go away as stop/ask triggers. `noProgressCount` remains as an input to the detector, not a second policy.

### Signals (any one is a stall tick)

All counters are **consecutive / sliding**, never lifetime. Today’s `successCounts` map never resets; that is a bug relative to this spec. A third `read_file` of the same path later in the run must not stall if mutations or Continue happened in between.

| Signal | Threshold | Notes |
|---|---|---|
| Duplicate evidence hash | 3 consecutive non-novel results | Same tool + args + result prefix. A **new** hash resets this counter to 0. Unique greps are not a duplicate stall; they may still feed thrash. |
| Alternating A/B loop | sliding 4-call tail `ABAB` with `A ≠ B` | Tail cleared on episode reset. |
| Same successful signature | 3 **consecutive** successes of one signature | Consecutive, not 3 lifetime hits. Resets when a different signature succeeds, on error, or on episode reset. Catches edit-reread after the file stabilizes and identical greps. |
| Unique-read thrash | 12 consecutive successful read/search/list/index results with **no** mutation and **no** `askQuestions` in Agent, non-conversational, after Orient | Novelty is not progress toward done. Conversational lookup and Plan mode do not use this signal. A mutation or `askQuestions` resets the streak to 0. |

Do not treat first-pass exploration as a stall before 12 unique reads. Duplicate/loop/same-signature stay at 3 consecutive.

### Stall episode

- **Start** when a stall tick fires and the episode is idle.
- **Think consumed** after the think checkpoint has been sent on a subsequent inference.
- **Ask consumed** after a forced (or fallback) `askQuestions` has been presented.
- **Reset** (clear episode flags **and** detector counters: no-progress streak, success streak, signature tail, thrash streak) on: successful mutation; accepted `task_complete`; any `askQuestions` answer that is not Stop (Continue, Change approach, skip, autopilot, free text); or a verification-looking success that is not a repeat of the immediately previous verification signature.
- After reset, the next stall is a new episode (think again, then ask).

A stall tick while think is consumed and ask is not → ask this turn (do not think twice). Continue does not leave think consumed; the episode is fully reset.

If a think checkpoint and a window ask would land on the **same** inference, **ask wins** (`tool_choice` `askQuestions`, no think message).

### Mission-controller off and Plan mode

Production must never print the budget or stuck sentences, including `missionController: false` and Plan mode. Those modes still must not stop on the old 80-cap toast.

- **Plan mode:** no unique-read thrash; no 500-window ask. Loop until the model writes the plan / `reviewPlan` or the user cancels. Duplicate/alternating/same-signature may still think once then ask if the model is looping.
- **`missionController: false`:** no think/ask recovery and no turn-window ask. Loop until the model returns text without tools or the user cancels. Test-only `maxIterations` may still bound scripted runs. No budget/stuck markdown.

## Think checkpoint

Append a user message to the next normal model turn. Tools stay available (`tool_choice: auto`). Do not add a tool-less extra round-trip. Do not stream chain-of-thought; tool-turn text stays buffered as “Working…”.

The checkpoint must tell the model:

- The last actions did not move the objective (include last few evidence lines, already in `formatReminder`).
- Reason about what was tried, why it failed or did not converge, and one **different** next action.
- Either take that action or call `askQuestions` if the missing choice is the user’s (target, destructive outcome, acceptance criteria, or how to continue).

Replace today’s separate refocus (3) and replan (6) checkpoints with this single think step. Do not keep three escalate levels.

## Forced ask

When the policy says ask (second stall, or 500-turn window):

1. Next inference uses `tool_choice: { type: 'function', function: { name: 'askQuestions' } }` (type already exists on `ICoreAgentLanguageModelRequestOptions`; harness currently always sends `'auto'`).
2. Checkpoint tells the model to ask **one** focused question. For a window hit, required options include **Continue** (recommended), **Change approach**, **Stop here**. For a stall ask, the model may choose the question content; if it omits Continue/Stop, that is allowed as long as it is one real user decision.
3. `askQuestions` already pauses the tool loop on the carousel. When it returns, map answers:
   - **Stop** → `blocked_user_input`, end `run()`, no budget markdown. Never `cancelled`, never `budget_exhausted`.
   - **Continue**, skip, autopilot canned reply, or equivalent keep-going → reset stall episode **and** turn window; `tool_choice` back to `auto`; **no** extra think checkpoint; continue.
   - **Change approach** or any other concrete choice / free text → same reset as Continue (episode + window, no extra think); continue with the answer in the tool result (already the case).

### Fallback if the model does not call `askQuestions`

If that inference returns no `askQuestions` tool call (empty, text-only, or other tools), do **not** execute other tools from that turn. The harness invokes `vscode_askQuestions` itself with a constructed payload:

- Header: `Stuck` on a stall ask; `Continue?` on a 500-turn window ask.
- Question: short status (objective + last evidence line).
- Options: Continue (recommended), Change approach, Stop here.
- `allowFreeformInput: true`

Same carousel, same answer mapping. Then resume the loop. If even that invoke cannot run (no chat context), end as `blocked_user_input` with a short “I need a decision to continue.” — still not the budget sentence.

## Turn window (last-resort cap)

| Constant | Value | Role |
|---|---|---|
| `CORE_AGENT_TURN_WINDOW` | 500 | Ask trigger per window. Replaces 80 as the user-visible bound. |
| `CORE_AGENT_HARD_ITERATION_CAP` | remove as a stop | Do not map this to `budget_exhausted` in the harness. |
| `CORE_AGENT_DEFAULT_SOFT_PROGRESS_BUDGET` | remove as a stop | Detector thresholds above replace it. |
| `maxIterations` on `run()` | test-only bound | Scripted tests may pass a small `maxIterations` to stop a fixture from running forever. Production Agent runs must not stop on it and must not show max-iterations markdown. Eval fixtures that treated `BudgetExhausted` / `MaxIterations` / `Stuck` as success for a loop must expect think then ask (or a test `turnWindow` that forces the ask path). |

Count one window tick per harness iteration (one model inference), **before** that inference. The turn whose 1-based index in the window equals `turnWindow` is the forced ask, not a normal tool turn. `turnWindow: 3` → inferences 1–2 are normal; inference 3 is ask. Reset the window on Continue / skip / autopilot / Change approach / free text (any non-Stop ask answer). Do not reset the window on think. Do not reset on compaction.

`maxIterations` is a test-only hard stop for scripted fixtures (no production markdown). `turnWindow` (`CORE_AGENT_TURN_WINDOW`, overridable on `run()`) is the ask trigger. Do not use `maxIterations` as an ask trigger. Production Agent `run()` omits `maxIterations` (unbounded loop aside from cancel, verified complete, and asks).

## UI and prompt

- Delete or stop using `localize('coreAgent.budget', ...)` and `localize('coreAgent.stuck', ...)`.
- Mission section: drop the terminal-conditions line that lists `budget_exhausted` / `stuck`. Keep persist-until-done and the ask-vs-default rule. Add one line: if you are not converging, think of a different action or ask with `askQuestions`; the harness will also ask rather than stop.
- `blocked_user_input` is the only terminal state for Stop and for “ask cannot be presented.” Do not map those to `cancelled` or `budget_exhausted`. Structured outcome follows the same enum. `BudgetExhausted` / `Stuck` remain in the TypeScript enum only so old traces deserialize; the harness must not assign them for these paths.

## Architecture

Still one loop. Changes stay in existing modules:

| Module | Change |
|---|---|
| `coreAgentConstants.ts` | 500 window; delete or stop using 80/24 as stops; stall thresholds (3, 12) named. |
| `coreAgentStallDetector.ts` | Add thrash signal; return `none` \| `think` \| `ask`; episode state (think consumed). |
| `coreAgentMissionController.ts` | Remove `evaluateBudget` stop; `shouldEscalateStall` replaced by detector; think/ask reminder text. |
| `coreAgentHarness.ts` | Use detector action; `tool_choice` ask; fallback invoke; turn window; never budget/stuck markdown. |
| `prompts/sections/mission.ts` | Prompt edits above. |
| Tests | New detector unit tests (none exist); eval fixtures for think→ask, thrash, window ask, Continue resume. |

No new planner. No Copilot Chat changes. No Microsoft copyright headers on new files.

## Testing

Deterministic scripted-model suite (`coreAgentEval.test.ts` / harness unit tests):

1. Same `read_file` six times → think checkpoint appears once, then `askQuestions` (forced or fallback). If the scripted answer is Stop, `stopReason` is `blocked_user_input`. Otherwise the run continues or completes; it is never `budget_exhausted` / `stuck` / `max_iterations`.
2. Unique-read thrash: 12 different paths, no mutation, Agent edit request → think then ask.
3. Conversational “where is X?” with many unique reads → no thrash ask (lookup may complete with text).
4. Window: `turnWindow: 3` (test override) with always-progress unique mutations → ask at 3, not stop; Continue + more tools continues.
5. Fallback: model returns text-only on a forced-ask turn → harness carousel still runs (mock invoke).
6. Prompt snapshot: no `budget_exhausted` / mission-budget sentence.

Keep `npm run test-node -- --runGlob '**/coreAgent/test/**/*.test.js'` green. Do not claim UI verified without launch + Playwright: Chat panel, Core Agent, a scripted or live stall shows a question carousel and never the budget sentence.

## Non-goals

- Planner / worker / verifier rewrite
- Native extended-thinking / `reasoning` API as the stall mechanism
- Think every N tool calls
- Advertising `run_subagent`
- Changing Copilot Chat
- Removing compaction
- Product-specific UI names in prompts or questions (no Chat panel vs Agents window catalog)

## Related

- `docs/superpowers/specs/2026-08-19-mission-driven-core-agent-design.md` — mission controller; this spec replaces its stall/budget UX
- Claude Agent SDK loop: no default `max_turns`; optional spend cap; `AskUserQuestion` for user decisions
- Codex agent loop: no `--max-turns`; compact; stop on assistant message without tools
