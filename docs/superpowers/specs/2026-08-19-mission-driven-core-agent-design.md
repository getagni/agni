# Mission-Driven Core Agent

**Date:** 2026-08-19  
**Status:** Landed on `mission-driven-core-agent`; nested subagent harness is parked  
**Scope:** Lightweight mission controller around the existing Core Agent model loop  
**Companion plan:** `docs/superpowers/plans/2026-08-19-mission-driven-core-agent.md`

The original implementation brief lived only in Cursor (`~/.cursor/plans/mission-driven-core-agent_838eb38a.plan.md`). This spec is the repo copy, including decisions made while implementing.

## Problem

Core Agent already has a model-driven tool loop. It still failed in ways a planner/worker rewrite would not fix:

- mutations before the target was chosen
- “done” as prose with no verification
- repeated successful tool calls that made no progress
- serial independent reads
- unbounded context and a flat iteration cap
- history / circuit-breaker / wire-name bugs that made the loop untrustworthy

## Decision

Use a **lightweight mission controller**, not a planner/worker rewrite. The controller owns objective, evidence, budgets, and terminal status. The model still chooses implementation actions.

There is **no** extra “think every N calls” round-trip. A compact checkpoint is appended to the next normal model turn only after a phase change, stall, related failures, compaction, user redirect, or a rejected completion.

## Success criteria

- Correct target before mutation.
- Verified completion, not text-only claims.
- No free-running no-progress loops.
- Fewer model round trips without sacrificing task success.
- Concurrent independent reads/searches.
- Bounded context, tool, retry, and wall-clock growth.
- Stable behavior across capability-profiled OpenAI-compatible models.
- **No VS Code product catalog in Core Agent.** Do not hardcode Chat panel vs Agents window or any other this-repo UI surface. Ambiguity is a generic rule: ask only when the **user request** states a real choice of targets.

## Target loop

```
User request
  → Orient / ground scope
      → material ambiguity in the request → askQuestions (one focused question)
      → otherwise create mission state
  → Model chooses next bounded action
  → Dependency-aware tool scheduler
  → Record results and evidence
      → progress? continue
      → no progress? event-driven refocus on the next inference
      → completion requested? validate evidence
          → missing → continue
          → satisfied → completed_verified
```

## Architecture

`CoreAgentHarness.run` remains the single loop. New focused modules sit beside it:

| Module | Responsibility |
|---|---|
| `coreAgentMissionController.ts` | Immutable objective, phase, evidence ledger, completion gate, terminal states |
| `coreAgentAmbiguityGuard.ts` | Block mutating/launch tools when the **user request** states a real target choice and clarification has not happened |
| `coreAgentToolScheduler.ts` | Parallelize independent read/search; serialize edits, shell, interactive, long-running |
| `coreAgentContextManager.ts` | Compact stale tool results near the input window; store oversized outputs as artifacts |
| `coreAgentStallDetector.ts` | Repeated success / no-progress / alternating loops → refocus → replan → stuck |
| `coreAgentRequestContext.ts` | Variables, attachments, cwd, location, mode on the prompt |
| `coreAgentWorkspaceDiscoveryCache.ts` | Cache AGENTS.md / skills per workspace version |
| `coreAgentHarnessOutcome.ts` | Structured traces for evals |

`IConfigurationService` is a required harness constructor argument. Token length uses `ILanguageModelsService.computeTokenLength` with a `length/4` fallback.

### Terminal states

`completed_verified`, `blocked_user_input`, `blocked_environment`, `budget_exhausted`, `stuck`, `cancelled`, `failed`.

### Completion

Autonomous Agent-mode tasks complete only via `task_complete` (`TaskCompleteToolId`, OpenAI name `task_complete`) with `summary`, `acceptanceCriteria`, and `evidenceToolCallIds`. Conversational lookup may finish with a direct answer. Mutations without post-mutation verification are rejected unless the user waived checks.

When the model emits final text without completion, the harness continues with a short mission reminder rather than stopping immediately.

### Ambiguity (locked after review)

Ask with `askQuestions` only when the missing choice changes the **target**, a **destructive outcome**, or **acceptance criteria**. Otherwise choose a sensible default and proceed.

The guard fires only on the user request text (`which … or`, `either … or`, `two/both/multiple` + plausible/copies/targets, `before editing either`). Tool evidence mentioning product UI names does **not** count. The mission prompt uses the generic phrase “multiple materially different targets” and must not name Chat panel, Agents window, or other this-product surfaces.

### Parallel tools

Read/search/index and harmless todo updates may overlap (`Promise.allSettled`, bounded concurrency, stable result order). Edits, `run_shell`, interactive tools, and `run_shell_job` serialize.

Provider profiles own parallel support. GLM (`openrouter-glm`) keeps `parallelToolCalls: false` until live eval shows reliable arguments. OpenAI/generic: true, max 8.

### Context and stall

Soft progress budget 24, hard cap 80 (replacing a flat 200-iteration hatch). Stall detector: refocus after 3 no-progress events, replan after 6, stuck after 9. Compact outbound model context only; persisted chat history stays full.

### Tool ergonomics

- `read_file`: small files unscoped (≤250 lines and ≤32 KiB); large files need range(s); multiple ranges in one call.
- `index`: optional low-token orientation, not required before every read.
- `grep_search`: literal by default; path/glob/include/exclude/maxResults/context.
- `list_dir`: maxDepth + pattern, bounded entries.
- `apply_patch`: multi-hunk / create-file without shell workarounds.
- Result envelope: status, summary, truncation/artifact, diagnostics, retryability, suggested next action.

### Background jobs (landed)

`run_shell({ background: true })` returns a `jobId`. `run_shell_job` polls or cancels. Only for builds, watchers, and servers — not a substitute for the read scheduler.

### Subagents (parked)

`run_subagent` exists as `src/vs/workbench/contrib/coreAgent/common/tools/runSubagentTool.ts` with parse/caps and a `CoreAgentSubagentRunner` hook. It is **not registered**, **not on the Agent tool list**, and `chat.coreAgent.subagents` **defaults false**.

Without a nested harness, invoke can only return “Subagent runner is not available in this session.” Do not advertise the tool until a child `CoreAgentHarness` (or equivalent) is injected as the runner.

Locked constraints for that future work:

- Parent owns target choice, mutations, integration, and `task_complete`.
- Default `readOnly: true`. Writes stay rejected unless the parent grants an isolated worktree.
- Caps already in `coreAgentConstants.ts`: max turns 16, fan-out 2, depth 1.
- Child must not receive `run_subagent` (depth 1). Restrict the child with `ICoreAgentHarnessRunOptions.allowedToolIds` (read/search/index/list only), not by hoping the Agent catalog is already safe.
- Fan-out is per parent `run()`, not process-global. Swallow child chat `progress`.
- Tests enable the tool with `harnessOptions.subagents: true`. Keep `chat.coreAgent.subagents` false until evals show a quality gain.

Do not reuse Copilot Chat’s `chat/common/tools/builtinTools/runSubagentTool.ts` as the Core Agent tool. That is a different product path. The Core Agent tool + runner stay under `contrib/coreAgent`.

## Settings (experimental, reversible)

| Key | Default | Meaning |
|---|---|---|
| `chat.coreAgent.missionController` | `true` | Evidence, verified completion, terminal states |
| `chat.coreAgent.parallelScheduler` | `true` | Bounded parallel reads (also requires profile `parallelToolCalls !== false`) |
| `chat.coreAgent.compaction` | `true` | Compact outbound context near the input window |
| `chat.coreAgent.subagents` | `false` | Offer `run_subagent`. Off until a nested harness exists |

## Prompts

New `prompts/sections/mission.ts`. Bias-to-action and mission share the same ask-vs-default rule. Intermediate model text on a tool turn is buffered; the UI gets “Working…” until tools finish. User-facing markdown is for outcomes, not narrated reasoning.

## Evals

- Deterministic scripted-model suite: `src/vs/workbench/contrib/coreAgent/test/common/coreAgentEval.test.ts` via `coreAgentEvalHarness.ts`.
- Opt-in live suite: `CORE_AGENT_LIVE_EVAL=1` plus `CUSTOM_LLM_URL` / token. CI stays skipped.
- Structured outcome: stop reason, iterations, batches, normalized calls, duplicate-call rate, errors, elapsed ms, approximate context tokens, mutations, verification evidence.

Ambiguity fixture is generic (“two plausible copies”), not Chat panel vs Agents window.

## Non-goals

- Planner / worker / verifier trio
- Product-specific UI catalogs in prompts or guards
- Advertising `run_subagent` before a nested harness
- Re-enabling GLM parallel tool calls without live measurement
- Changing Copilot Chat (`extensions/copilot/**`)
- Microsoft copyright headers on new files

## Related

- `docs/superpowers/specs/2026-08-16-core-agent-agents-md-design.md` — AGENTS.md injection (already landed; this work caches discovery)
- `docs/superpowers/plans/2026-08-07-core-agent-system-prompts.md` — Agent + Plan prompt layout this controller sits on
