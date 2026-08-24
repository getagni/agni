# Mission Stall Recovery Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Stop showing “mission budget exhausted”; on stall think once then `askQuestions`; 500-turn window asks instead of dying.

**Architecture:** Keep `CoreAgentHarness.run`. `CoreAgentStallDetector` becomes the recovery advisor (`none` | `think` | `ask`) with consecutive counters and episode reset. The harness sends a think checkpoint, then forces `askQuestions` (`tool_choice` + fallback invoke). `turnWindow` (default 500) is an ask trigger, not a stop. Production omits `maxIterations`.

**Tech Stack:** TypeScript, workbench `coreAgent`, existing `vscode_askQuestions`, `npm run test-node -- --runGlob '**/coreAgent/test/**/*.test.js'`.

**Spec:** `docs/superpowers/specs/2026-08-22-mission-stall-recovery-design.md`

**Worktree:** `.worktrees/mission-stall-recovery` on branch `mission-stall-recovery`. Do not add Microsoft copyright headers on new files.

---

## File structure

```
src/vs/workbench/contrib/coreAgent/
├── common/
│   ├── coreAgentConstants.ts          # TURN_WINDOW=500, stall 3, thrash 12
│   └── harness/
│       ├── coreAgentStallDetector.ts  # none|think|ask, consecutive, episode, thrash
│       ├── coreAgentAskDecision.ts    # Stop vs Continue from askQuestions JSON
│       ├── coreAgentMissionController.ts  # drop budget/stuck stops; think/ask reminders
│       ├── coreAgentHarness.ts        # wire detector, tool_choice, fallback, window
│       ├── coreAgentHarnessTypes.ts   # turnWindow; maxIterations test-only
│       └── prompts/sections/mission.ts
└── test/common/
    ├── harness/coreAgentStallDetector.test.ts   # create
    ├── harness/coreAgentAskDecision.test.ts     # create
    ├── harness/coreAgentPromptSections.test.ts
    ├── harness/coreAgentPromptSnapshots.test.ts
    └── coreAgentEval.test.ts
```

---

### Task 1: Stall detector

**Files:**
- Create: `src/vs/workbench/contrib/coreAgent/test/common/harness/coreAgentStallDetector.test.ts`
- Modify: `src/vs/workbench/contrib/coreAgent/common/harness/coreAgentStallDetector.ts`
- Modify: `src/vs/workbench/contrib/coreAgent/common/coreAgentConstants.ts`

- [ ] Failing tests: 3 consecutive same-success → think; next tick with think consumed → ask; unique hashes do not duplicate-stall; 12 unique reads with thrash on → think; mutation resets episode; signature map is consecutive not lifetime.
- [ ] Implement detector returning `none` | `think` | `ask`; `noteThinkSent()` / `resetEpisode()`.
- [ ] Tests pass.

### Task 2: Ask decision + mission reminders

**Files:**
- Create: `coreAgentAskDecision.ts` + test
- Modify: `coreAgentMissionController.ts` (`formatReminder('think'|'ask'|'completion')`; remove `evaluateBudget` / `shouldEscalateStall` as policies)

- [ ] Stop if selected/freeText matches Stop here / `\bstop\b`; skip/autopilot/Continue → continue.
- [ ] Think/ask reminder copy per spec.

### Task 3: Harness loop

**Files:**
- Modify: `coreAgentHarness.ts`, `coreAgentHarnessTypes.ts`

- [ ] Production: no default `maxIterations`; `turnWindow` default 500; 1-based index, that turn is forced ask (ask wins over think).
- [ ] Use detector action: think checkpoint next turn; then `tool_choice` askQuestions; if no askQuestions call, do not run other tools, invoke `vscode_askQuestions` with header `Stuck` or `Continue?`.
- [ ] Stop → `blocked_user_input`; else reset episode + window, no extra think.
- [ ] Delete budget/stuck markdown. `maxIterations` only when explicitly passed (tests).
- [ ] Plan: no thrash, no window ask. `missionController: false`: no recovery, no window, no budget toast.

### Task 4: Prompt

- [ ] Mission section: drop terminal-conditions list; add converge → different action or askQuestions.
- [ ] Snapshots/sections tests assert no `budget_exhausted`.

### Task 5: Evals

- [ ] Same `read_file` loop → think then askQuestions invoke; Stop → `blocked_user_input`; Continue continues.
- [ ] 12 unique paths, Agent edit request → think then ask.
- [ ] Conversational “where is X?” many unique reads → no thrash ask.
- [ ] `turnWindow: 3` with unique mutations → ask at 3, Continue resumes.
- [ ] Forced-ask turn returns text-only → fallback invoke.
- [ ] Rewrite stuck-loop eval that accepted BudgetExhausted/Stuck.

### Task 6: Verify

```bash
npm run test-node -- --runGlob '**/coreAgent/test/**/*.test.js'
```

No budget/stuck strings in chat progress for those fixtures.
