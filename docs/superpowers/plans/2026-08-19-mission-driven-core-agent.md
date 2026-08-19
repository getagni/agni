# Mission-Driven Core Agent Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A lightweight mission controller around the existing Core Agent model loop: correct target before mutation, verified completion, no no-progress loops, bounded parallel reads, and reversible flags.

**Architecture:** Keep `CoreAgentHarness.run` as the single loop. Add focused modules for mission state, ambiguity, scheduling, stall, compaction, request context, and eval traces. Do not rewrite into planner/worker. Nested `run_subagent` stays parked until a child harness exists.

**Tech Stack:** TypeScript, workbench `coreAgent`, OpenAI Chat Completions, `npm run typecheck-client`, `npm run test-node -- --runGlob '**/coreAgent/test/**/*.test.js'`.

**Spec:** `docs/superpowers/specs/2026-08-19-mission-driven-core-agent-design.md`

**Status:** Controller, tools, prompts, evals, and background jobs have landed on branch `mission-driven-core-agent` (main checkout, not a nested worktree). Remaining work is Task 10 (nested subagent harness). Do not edit the Cursor-local copy at `~/.cursor/plans/mission-driven-core-agent_838eb38a.plan.md`.

---

## File structure

```
src/vs/workbench/contrib/coreAgent/
├── browser/coreAgentTools.contribution.ts     # registers tools; run_subagent intentionally omitted
├── common/
│   ├── coreAgentConfiguration.ts              # experimental flags
│   ├── coreAgentConstants.ts                  # tool ids, budgets, caps
│   ├── coreAgentProviderProfile.ts            # GLM parallel off; OpenAI/generic max 8
│   ├── openAiChatCompletions.ts               # parallel_tool_calls from profile
│   ├── harness/
│   │   ├── coreAgentHarness.ts                # wires controller, scheduler, stall, compaction
│   │   ├── coreAgentHarnessTypes.ts
│   │   ├── coreAgentHarnessOutcome.ts
│   │   ├── coreAgentHarnessDebug.ts
│   │   ├── coreAgentMissionController.ts
│   │   ├── coreAgentAmbiguityGuard.ts         # user-stated choice only; no product UI catalog
│   │   ├── coreAgentToolScheduler.ts
│   │   ├── coreAgentToolSelector.ts           # history order; Agent list excludes run_subagent
│   │   ├── coreAgentContextManager.ts
│   │   ├── coreAgentStallDetector.ts
│   │   ├── coreAgentRequestContext.ts
│   │   ├── coreAgentWorkspaceDiscoveryCache.ts
│   │   └── prompts/sections/mission.ts
│   └── tools/
│       ├── applyPatchTool.ts
│       ├── coreAgentToolResult.ts
│       ├── grepSearchTool.ts                  # literal default
│       ├── listDirTool.ts
│       ├── readFileTool.ts                    # unscoped small files
│       ├── replaceStringTool.ts
│       ├── runShellTool.ts                    # background → jobId
│       ├── runShellJobTool.ts
│       └── runSubagentTool.ts                 # kept, not registered
└── test/
    └── common/                                # unit tests, including scripted eval harness
        ├── harness/
        ├── tools/
        ├── coreAgentEvalHarness.ts
        ├── coreAgentEval.test.ts
        └── coreAgentLiveEval.test.ts

screenshots/mission-driven-core-agent/         # main-workbench Playwright captures
```

Do **not** add Microsoft copyright headers to new files. Do **not** edit `extensions/copilot/**`. Do **not** include unrelated dirty files (`chatCompositeBar.ts`, session-tab screenshots, skills copies, `.worktrees/workspace-chat-tab-close`, etc.).

---

## Decisions that changed during implementation

Recorded so a later agent does not reintroduce them.

1. **No VS Code product knowledge.** The original Cursor plan used Chat panel vs Agents window as the wrong-surface regression. After review, that catalog was stripped from the guard, mission prompt, and eval fixture. Ambiguity is generic and request-text-only.
2. **`run_subagent` is disabled.** A tool shell with no nested harness always failed at invoke. Keep the file and parse tests; do not register or list the tool; `chat.coreAgent.subagents` defaults `false`.
3. **Do not reuse Copilot Chat’s `RunSubagentTool`.** Core Agent owns `contrib/coreAgent/common/tools/runSubagentTool.ts`.
4. **GLM parallel stays off** until live eval measures it.
5. **Incidental, not this work:** `chatInputPart.ts` `RawContextKey.read` was a pre-existing watch error (observe `hasActiveRequest` via `observableFromEvent`). Do not treat it as part of the controller.

---

### Task 1: Structured traces and eval harness

**Files:**
- Create: `src/vs/workbench/contrib/coreAgent/common/harness/coreAgentHarnessOutcome.ts`
- Create: `src/vs/workbench/contrib/coreAgent/test/common/coreAgentEvalHarness.ts`
- Create: `src/vs/workbench/contrib/coreAgent/test/common/coreAgentEval.test.ts`
- Create: `src/vs/workbench/contrib/coreAgent/test/common/coreAgentLiveEval.test.ts`
- Modify: `src/vs/workbench/contrib/coreAgent/common/harness/coreAgentHarness.ts`
- Modify: `src/vs/workbench/contrib/coreAgent/common/harness/coreAgentHarnessTypes.ts`
- Test: `src/vs/workbench/contrib/coreAgent/test/common/harness/coreAgentHarnessOutcome.test.ts`

- [x] **Done.** Opt-in `collectStructuredOutcome` records stop reason, iterations, batches, normalized calls, duplicate-call rate, errors, elapsed ms, approximate context tokens, mutations, verification evidence. Deterministic fixtures: empty output, max iterations, cancel, unknown tool, duplicate success, mixed read/write, history growth, circuit-breaker explanation, read-only lookup, minimal edit, parallel reads, generic ambiguity/scope trap, multi-turn edit-and-test, context pressure, stuck loop. Live suite skipped in CI.

---

### Task 2: Correctness and grounding

**Files:**
- Modify: `src/vs/workbench/contrib/coreAgent/common/harness/coreAgentToolSelector.ts`
- Modify: `src/vs/workbench/contrib/coreAgent/common/harness/coreAgentHarness.ts`
- Create: `src/vs/workbench/contrib/coreAgent/common/harness/coreAgentRequestContext.ts`
- Create: `src/vs/workbench/contrib/coreAgent/common/harness/coreAgentWorkspaceDiscoveryCache.ts`

- [x] **Done.** History keeps assistant text and tool calls in protocol order (`askQuestions` / `reviewPlan` / `task_complete` wire names). Circuit breaker gets one extra model turn. Request variables, attachments, cwd, location, and mode go on the prompt. AGENTS.md / skills discovery is cached. `IConfigurationService` is required on the harness. `computeTokenLength` with `length/4` fallback.

---

### Task 3: Mission state and verified completion

**Files:**
- Create: `src/vs/workbench/contrib/coreAgent/common/harness/coreAgentMissionController.ts`
- Create: `src/vs/workbench/contrib/coreAgent/common/harness/coreAgentAmbiguityGuard.ts`
- Test: `src/vs/workbench/contrib/coreAgent/test/common/harness/coreAgentMissionController.test.ts`

- [x] **Done.** Phases Orient / Act / Verify / Terminal. Evidence ledger keyed by tool-call ID. `task_complete` is the only verified completion signal for autonomous tasks. Conversational requests do not require mutations. Guard blocks mutating/launch tools only when the **user request** states a real choice. Tests assert Chat panel / Agents window names are not special.

---

### Task 4: Dependency-aware parallel scheduler

**Files:**
- Create: `src/vs/workbench/contrib/coreAgent/common/harness/coreAgentToolScheduler.ts`
- Modify: `src/vs/workbench/contrib/coreAgent/common/coreAgentProviderProfile.ts`
- Modify: `src/vs/workbench/contrib/coreAgent/common/openAiChatCompletions.ts`

- [x] **Done.** Independent reads overlap; mixed read/write serializes; cancellation and partial failures recorded. GLM `parallelToolCalls: false`. Flag `chat.coreAgent.parallelScheduler` default true, still gated on the profile.

---

### Task 5: Tool ergonomics

**Files:**
- Modify: `src/vs/workbench/contrib/coreAgent/common/tools/readFileTool.ts`
- Modify: `src/vs/workbench/contrib/coreAgent/common/tools/grepSearchTool.ts`
- Modify: `src/vs/workbench/contrib/coreAgent/common/tools/listDirTool.ts`
- Create: `src/vs/workbench/contrib/coreAgent/common/tools/applyPatchTool.ts`
- Create: `src/vs/workbench/contrib/coreAgent/common/tools/coreAgentToolResult.ts`
- Modify: `src/vs/workbench/contrib/coreAgent/browser/coreAgentTools.contribution.ts`

- [x] **Done.** Small unscoped reads; literal grep default; list_dir depth/pattern; apply_patch; shared result envelope.

---

### Task 6: Prompts

**Files:**
- Create: `src/vs/workbench/contrib/coreAgent/common/harness/prompts/sections/mission.ts`
- Modify: `src/vs/workbench/contrib/coreAgent/common/harness/prompts/sections/biasToAction.ts`
- Modify: `src/vs/workbench/contrib/coreAgent/common/harness/prompts/sections/doingTasks.ts`
- Modify: `src/vs/workbench/contrib/coreAgent/common/harness/prompts/sections/toolUse.ts`
- Modify: `src/vs/workbench/contrib/coreAgent/common/harness/prompts/sections/outputEfficiency.ts`
- Test: `src/vs/workbench/contrib/coreAgent/test/common/harness/coreAgentPromptSections.test.ts`
- Test: `src/vs/workbench/contrib/coreAgent/test/common/harness/coreAgentPromptSnapshots.test.ts`

- [x] **Done.** Shared ask-vs-default rule. Mission section is generic (no product UI names). Todo overlay is outcome-based, not “VERY frequently.” Tool-turn text buffered as “Working…”.

---

### Task 7: Stall and compaction

**Files:**
- Create: `src/vs/workbench/contrib/coreAgent/common/harness/coreAgentStallDetector.ts`
- Create: `src/vs/workbench/contrib/coreAgent/common/harness/coreAgentContextManager.ts`
- Modify: `src/vs/workbench/contrib/coreAgent/common/coreAgentConstants.ts` (`CORE_AGENT_DEFAULT_SOFT_PROGRESS_BUDGET`, `CORE_AGENT_HARD_ITERATION_CAP`, `CORE_AGENT_STALL_NO_PROGRESS_LIMIT`)

- [x] **Done.** Event-driven refocus / replan / stuck. Compact stale tool results; restore mission card; artifacts for oversized output. UI history is not compacted.

---

### Task 8: Background jobs (landed); subagent shell (parked)

**Files:**
- Create: `src/vs/workbench/contrib/coreAgent/common/tools/runShellJobTool.ts`
- Modify: `src/vs/workbench/contrib/coreAgent/common/tools/runShellTool.ts`
- Create: `src/vs/workbench/contrib/coreAgent/common/tools/runSubagentTool.ts` (kept, not registered)
- Modify: `src/vs/workbench/contrib/coreAgent/common/coreAgentConfiguration.ts`
- Modify: `src/vs/workbench/contrib/coreAgent/browser/coreAgentTools.contribution.ts`
- Modify: `src/vs/workbench/contrib/coreAgent/common/harness/coreAgentToolSelector.ts`
- Test: `src/vs/workbench/contrib/coreAgent/test/common/tools/applyPatchTool.test.ts` (parse/caps for subagent)

- [x] **Done (jobs).** `run_shell.background` + `run_shell_job` status/cancel.
- [x] **Done (disable subagent).** Tool not registered; not in `CORE_AGENT_EXECUTION_TOOL_IDS`; `_flag(..., CORE_AGENT_SUBAGENTS_CONFIG_KEY, false)`; setting default false. Parse tests still cover `readOnly` default and `maxTurns` cap.

---

### Task 9: Validation

**Commands:**
```bash
npm run typecheck-client
npm run test-node -- --runGlob '**/coreAgent/test/**/*.test.js'
```

- [x] **Done.** Client typecheck clean for this work. Core Agent node tests: 188 passing, 1 pending (live eval). Main-workbench Playwright (no `--agents`): Chat ready, Core Agent Model, pong, tool read, cancel via ⌘Escape. Screenshots under `screenshots/mission-driven-core-agent/`. Launch via `.claude/skills/launch/scripts/launch.sh` with `--disable-workspace-trust --skip-welcome --skip-release-notes` **after** `--`; then `ready-workbench.sh`. Do not press ⌃⌘I if chat is already open.

Live GLM eval still needs `CORE_AGENT_LIVE_EVAL=1` and CUSTOM_LLM credentials; not a CI gate.

---

### Task 10: Nested subagent harness (future)

Do this only when we are ready to implement a real child loop. Until then leave the tool unregistered.

**Files:**
- Create: `src/vs/workbench/contrib/coreAgent/common/harness/coreAgentSubagentRunner.ts`
- Modify: `src/vs/workbench/contrib/coreAgent/common/harness/coreAgentHarnessTypes.ts` — add `allowedToolIds?: readonly string[]` (and optionally `subagentDepth?: number`)
- Modify: `src/vs/workbench/contrib/coreAgent/common/harness/coreAgentHarness.ts` — honor `allowedToolIds`; keep `subagents` filter
- Keep: `src/vs/workbench/contrib/coreAgent/common/tools/runSubagentTool.ts`
- Modify: `src/vs/workbench/contrib/coreAgent/browser/coreAgentTools.contribution.ts`
- Modify: `src/vs/workbench/contrib/coreAgent/common/harness/coreAgentToolSelector.ts`
- Modify: `src/vs/workbench/contrib/coreAgent/test/common/coreAgentEvalHarness.ts` — only if you need a documented turn-queue helper; a shared `sendChatRequest` counter is enough
- Modify: `src/vs/workbench/contrib/coreAgent/common/coreAgentConfiguration.ts` (keep default **false** until Step 5)
- Test: `src/vs/workbench/contrib/coreAgent/test/common/harness/coreAgentToolSelector.test.ts`
- Test: `src/vs/workbench/contrib/coreAgent/test/common/coreAgentEval.test.ts` (or a new `coreAgentSubagent.test.ts` next to it)

**Constraints (from spec):**

- Inject `CoreAgentSubagentRunner` that runs a **child** `CoreAgentHarness.run` with `maxIterations = input.maxTurns` (capped at `CORE_AGENT_MAX_SUBAGENT_TURNS`).
- Child tools come from `ICoreAgentHarnessRunOptions.allowedToolIds`, not from hoping the Agent catalog is already read-only. Intersect `input.allowedTools` with read/search/index/list ids. Always omit `CORE_AGENT_RUN_SUBAGENT_TOOL_ID`.
- Child `subagents: false` (depth 1). Fan-out is counted **per parent `run()`**, not process-global, so unrelated sessions are not blocked. Cap at `CORE_AGENT_MAX_SUBAGENT_FANOUT`; extra calls error rather than queue unbounded.
- Copy parent `sessionResource`, working directory, `location`, and `userSelectedModelId` onto the synthetic child request. `message: input.prompt` alone drops cwd.
- Swallow child `progress` (or map only to tool progress). Forwarding `run`’s callback leaks child markdown / “Working…” into the parent chat.
- Parent remains responsible for target choice, file mutations, integration, and `task_complete`. Child returns a concise evidence string.
- In tests, turn the tool on with `harnessOptions: { subagents: true }`. Do **not** flip `chat.coreAgent.subagents` default until Step 5. `run()` filters `CORE_AGENT_RUN_SUBAGENT_TOOL_ID` when the flag is off; `resolveToolIdFromOpenAiName` only sees that list, so a scripted `run_subagent` becomes “Unknown tool”.

**Nested scripted-eval recipe:** Parent and child share one `ILanguageModelsService`, so they share one `sendChatRequest` turn list. Do not call `runScriptedEval` twice. Register `CoreAgentRunSubagentTool` **with a real runner** plus `read_file` in `registerTools`, pass `harnessOptions: { subagents: true, collectStructuredOutcome: true }`, and script turns in invocation order:

1. Parent: `tool_use` `run_subagent` (prompt + description).
2. Child (nested `run` consumes the next turn): `tool_use` `read_file`.
3. Child: final text (no `task_complete`).
4. Parent: final text or `task_complete` citing the subagent result.

If the child would mutate, script a `replace_string_in_file` as turn 2 on a child whose `allowedToolIds` is read-only and assert the invoke is rejected / never reaches the replace tool. `modelTurns` counts parent+child inferences together.

- [ ] **Step 1: Write failing tests for the runner contract**

Cover at least:

1. `parseSubagentParams` still rejects writes (already exists; keep it).
2. Nested scripted eval using the recipe above: parent delegates; child reads once; parent chat progress contains no child “Working…” / child markdown; `tools.invocations` has `run_subagent` then `read_file`, never `replace_string`.
3. Fan-out: two concurrent children allowed; a third while both run fails. Counter lives on the parent-run runner instance.
4. Child `allowedToolIds` omits `CORE_AGENT_RUN_SUBAGENT_TOOL_ID`; a scripted child `run_subagent` is unknown/rejected.
5. Tool selector still asserts `!ids.includes(CORE_AGENT_RUN_SUBAGENT_TOOL_ID)` until Step 3 puts it on the Agent list.

- [ ] **Step 2: Run tests and confirm the nested-run cases fail** (no runner / no `allowedToolIds` / tool not registered).

Run: `npm run test-node -- --runGlob '**/coreAgent/test/**/*.test.js'`  
Expected: new nested-run tests FAIL.

- [ ] **Step 3: Implement the runner and register the tool**

1. Add `allowedToolIds?: readonly string[]` to `ICoreAgentHarnessRunOptions`. In `CoreAgentHarness.run`, after `resolveCoreAgentTools`, intersect with that list when present, then apply the existing `subagentsEnabled` filter.
2. Create `coreAgentSubagentRunner.ts` that:
   - holds in-flight count for this parent run;
   - builds a synthetic `IChatAgentRequest` from `input.prompt` plus copied session/cwd/location/model;
   - calls child `harness.run(..., { subagents: false, allowedToolIds, maxIterations: input.maxTurns, missionController: true })`;
   - uses a no-op or tool-progress-only `progress` callback;
   - returns formatted evidence (status + summary + details), not a transcript dump.
3. Register in `CoreAgentToolsContribution` with that runner (`instantiationService.createInstance` as needed). Do not register a no-op tool.
4. Add `CORE_AGENT_RUN_SUBAGENT_TOOL_ID` back to `CORE_AGENT_EXECUTION_TOOL_IDS`.
5. Leave `chat.coreAgent.subagents` default **false**. Harness `_flag` fallback stays `false`.
6. Update the tool-selector test to `assert.ok(ids.includes(CORE_AGENT_RUN_SUBAGENT_TOOL_ID))`. Production still hides the tool unless the setting or `harnessOptions.subagents` is true.

- [ ] **Step 4: Run Core Agent tests and typecheck**

```bash
npm run typecheck-client
npm run test-node -- --runGlob '**/coreAgent/test/**/*.test.js'
```

Expected: 0 failures, live eval still pending without credentials.

- [ ] **Step 5: Eval, then consider enabling the flag**

Add a deterministic fixture: noisy exploration delegated, parent integrates with one edit + verification. Only then change `chat.coreAgent.subagents` default to `true` and the harness `_flag(..., true)` fallback. Do not advertise in prompts beyond the tool schema.

---

## Verification cheat sheet

```bash
npm run typecheck-client
npm run test-node -- --runGlob '**/coreAgent/test/**/*.test.js'
```

Live (optional):

```bash
CORE_AGENT_LIVE_EVAL=1 CUSTOM_LLM_URL=... CUSTOM_LLM_TOKEN=... npm run test-node -- --runGlob '**/coreAgent/test/common/coreAgentLiveEval.test.js'
```

UI: main workbench only (Chat panel). Launch skill + `ready-workbench.sh`. Do not use `--agents` unless testing that window.

---

## Settings reference

| Key | Default now | Notes |
|---|---|---|
| `chat.coreAgent.missionController` | `true` | Reversible |
| `chat.coreAgent.parallelScheduler` | `true` | Also requires profile parallel support |
| `chat.coreAgent.compaction` | `true` | Outbound context only |
| `chat.coreAgent.subagents` | `false` | Stay false until Task 10 |
