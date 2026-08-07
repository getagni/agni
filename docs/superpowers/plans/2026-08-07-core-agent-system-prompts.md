# Core Agent System Prompts Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Collapse Core Agent to two harness modes (Agent + Plan), then upgrade system prompts to Claude Code–quality using layered sections, static/dynamic splitting, and per-mode behavioral guidance absorbed from the retired Ask/Edit modes.

**Architecture:** Keep the existing `prompts/` file-per-mode layout. Phase 0 removes `Ask`/`Edit` harness modes and maps all execution work to **Agent** (full tool surface) while **Plan** stays read-only + `review_plan` + `ask_questions`. Phase 1+ introduces reusable prompt *sections* (safety, task behavior, tool routing, output efficiency, environment) composed differently per mode, with a cache boundary between static rules and dynamic session context.

**Tech Stack:** TypeScript, VS Code workbench `coreAgent` module, OpenAI Chat Completions API, unit tests via `scripts/test.sh`.

**Reference:** Claude Code v2.1.88 leaked prompt analysis ([claw-decode](https://github.com/fattail4477/claw-decode), [FULL_SYSTEM_PROMPT.md](https://github.com/fattail4477/claw-decode/blob/main/prompts/FULL_SYSTEM_PROMPT.md), [steal-these-patterns.md](https://github.com/fattail4477/claw-decode/blob/main/guides/steal-these-patterns.md)).

---

## Current State

| Harness mode | Chat UI source | Tools (count) | Prompt file |
|---|---|---|---|
| Ask | `ChatModeKind.Ask` | 3 read-only | `coreAgentAskModePrompt.ts` |
| Edit | `ChatModeKind.Edit` | 4 (+ replace) | `coreAgentEditModePrompt.ts` |
| Agent | `ChatModeKind.Agent` | 9 (full) | `coreAgentAgentModePrompt.ts` |
| Plan | custom mode name `plan` | 5 (read + review) | `coreAgentPlanModePrompt.ts` |

Agent registration (`coreAgent.ts`) exposes `[Ask, Edit, Agent]` — Plan is detected by name but not registered on the agent.

**Mode picker:** Global — always shows Ask, Agent, Edit + all custom modes. No per-agent filtering API exists today.

---

## Target State

| Harness mode | Chat UI | Tools | Behavior absorbed |
|---|---|---|---|
| **Agent** | Default execution mode | 9 (full set) | Ask Q&A + Edit precision + autonomous coding |
| **Plan** | Dedicated plan mode in picker | 5 (read-only + review) | Research-only planning, no edits |

Core Agent harness/backend will:
- Register **Agent** as its only builtin `ChatModeKind` on the agent.
- Register **Plan** as a built-in custom mode scoped to Core Agent.
- Map legacy `Ask`/`Edit` sessions → Agent harness (backward compat).

**UI gap (not implemented today):** The chat mode picker is **global**. `ModePickerActionItem` always lists all workbench builtin modes (Ask, Agent, Edit) plus every custom mode. `IChatAgentData.modes` only selects which default agent handles a `ChatModeKind` — it does **not** filter the picker. Task 5 adds per-agent mode picker filtering so Core Agent users only see **Agent** and **Plan**.

---

## File Structure (after all phases)

```
src/vs/workbench/contrib/coreAgent/common/harness/
├── coreAgentPromptBuilder.ts          # mode router (Agent | Plan only)
├── coreAgentHarnessTypes.ts           # enum: Agent, Plan
├── coreAgentToolSelector.ts           # 2 tool sets
├── prompts/
│   ├── coreAgentPromptShared.ts       # identity, cache boundary, env builder
│   ├── coreAgentAgentModePrompt.ts    # composes sections for Agent
│   ├── coreAgentPlanModePrompt.ts     # composes sections for Plan
│   └── sections/
│       ├── safety.ts                  # security boundaries, URL policy
│       ├── systemRules.ts             # markdown, permissions, reminders
│       ├── doingTasks.ts              # read-before-edit, scope, verify
│       ├── actionsWithCare.ts         # reversibility × blast radius
│       ├── toolUse.ts                 # routing, parallel/sequential, param rules
│       ├── outputEfficiency.ts        # concision, code citation format
│       └── planOutput.ts              # plan markdown structure
src/vs/workbench/contrib/chat/common/participants/
├── chatAgents.ts                      # IChatAgentMetadata.visibleModeIds (Task 5)
src/vs/workbench/contrib/chat/browser/widget/input/
├── modePickerActionItem.ts            # filter picker by visibleModeIds (Task 5)
├── chatInputPart.ts                   # reset invalid mode on agent switch (Task 5)
```

---

## Phase 0 — Collapse to Agent + Plan

### Task 0: Update harness mode enum

**Files:**
- Modify: `src/vs/workbench/contrib/coreAgent/common/harness/coreAgentHarnessTypes.ts`

- [ ] **Step 1: Remove Ask and Edit from enum**

```typescript
export enum CoreAgentHarnessMode {
	Agent = 'agent',
	Plan = 'plan',
}
```

- [ ] **Step 2: Run typecheck to surface all call sites**

Run: `npm run typecheck-client 2>&1 | rg "CoreAgentHarnessMode\.(Ask|Edit)" || true`

Expected: compile errors listing every reference to remove.

---

### Task 1: Simplify tool selector

**Files:**
- Modify: `src/vs/workbench/contrib/coreAgent/common/harness/coreAgentToolSelector.ts`

- [ ] **Step 1: Delete `ASK_TOOL_IDS` and `EDIT_TOOL_IDS`**

Keep `AGENT_TOOL_IDS` (rename to `CORE_AGENT_EXECUTION_TOOL_IDS`) and `PLAN_TOOL_IDS`.

- [ ] **Step 2: Simplify switch**

```typescript
export function getCoreAgentToolIdsForMode(mode: CoreAgentHarnessMode): readonly string[] {
	switch (mode) {
		case CoreAgentHarnessMode.Plan:
			return PLAN_TOOL_IDS;
		case CoreAgentHarnessMode.Agent:
		default:
			return CORE_AGENT_EXECUTION_TOOL_IDS;
	}
}
```

- [ ] **Step 3: Write unit test**

Create: `src/vs/workbench/contrib/coreAgent/test/common/harness/coreAgentToolSelector.test.ts`

```typescript
suite('CoreAgent tool selector', () => {
	test('Agent mode exposes execution tools including terminal', () => {
		const ids = getCoreAgentToolIdsForMode(CoreAgentHarnessMode.Agent);
		assert.ok(ids.includes(TerminalToolId.RunInTerminal));
		assert.ok(ids.includes(CORE_AGENT_REPLACE_STRING_TOOL_ID));
	});

	test('Plan mode excludes edit and terminal tools', () => {
		const ids = getCoreAgentToolIdsForMode(CoreAgentHarnessMode.Plan);
		assert.ok(!ids.includes(CORE_AGENT_REPLACE_STRING_TOOL_ID));
		assert.ok(!ids.includes(TerminalToolId.RunInTerminal));
		assert.ok(ids.includes(ReviewPlanToolId));
	});
});
```

- [ ] **Step 4: Run test**

Run: `./scripts/test.sh --run src/vs/workbench/contrib/coreAgent/test/common/harness/coreAgentToolSelector.test.ts`

Expected: PASS

---

### Task 2: Update mode resolution

**Files:**
- Modify: `src/vs/workbench/contrib/coreAgent/common/harness/coreAgentPromptBuilder.ts`

- [ ] **Step 1: Map Ask/Edit/Agent → Agent; plan name → Plan**

```typescript
export function resolveCoreAgentHarnessMode(request: IChatAgentRequest, chatService: IChatService): CoreAgentHarnessMode {
	const session = chatService.getSession(request.sessionResource);
	const reqModel = session?.getRequests().find(r => r.id === request.requestId);
	const modeKind = reqModel?.modeInfo?.kind;
	const modeName = reqModel?.modeInfo?.modeInstructions?.name ?? request.modeInstructions?.name;

	if (modeName && /^plan$/i.test(modeName)) {
		return CoreAgentHarnessMode.Plan;
	}

	// Ask, Edit, Agent, and unknown → execution mode
	switch (modeKind) {
		case ChatModeKind.Ask:
		case ChatModeKind.Edit:
		case ChatModeKind.Agent:
		default:
			return CoreAgentHarnessMode.Agent;
	}
}
```

- [ ] **Step 2: Remove Ask/Edit branches from `buildCoreAgentSystemPrompt` switch**

- [ ] **Step 3: Delete obsolete prompt files**

Delete:
- `src/vs/workbench/contrib/coreAgent/common/harness/prompts/coreAgentAskModePrompt.ts`
- `src/vs/workbench/contrib/coreAgent/common/harness/prompts/coreAgentEditModePrompt.ts`

---

### Task 3: Merge Ask/Edit guidance into Agent prompt (minimal pass)

**Files:**
- Modify: `src/vs/workbench/contrib/coreAgent/common/harness/prompts/coreAgentAgentModePrompt.ts`

- [ ] **Step 1: Add absorbed behaviors as bullet sections**

Add these paragraphs (exact wording can be refined in Phase 2):

```typescript
const AGENT_MODE_BEHAVIOR = [
	'Adapt to the user request:',
	'- Questions and exploration: answer using read/search tools; do not edit files or run terminal commands unless the user asks for changes.',
	'- Focused edits: read the target file first, make minimal precise edits, prefer replace_string_in_file over broad rewrites.',
	'- Full tasks: search before editing, verify changes (run tests/commands when appropriate), iterate until done.',
].join('\n');
```

- [ ] **Step 2: Run harness tests**

Run: `./scripts/test.sh --run src/vs/workbench/contrib/coreAgent/test/common/harness/coreAgentHarness.test.ts`

Expected: PASS (no behavior change to harness loop)

---

### Task 4: Register Agent + Plan in chat UI

**Files:**
- Modify: `src/vs/workbench/contrib/coreAgent/browser/coreAgent.ts`
- Create: `src/vs/workbench/contrib/coreAgent/browser/coreAgentPlanMode.contribution.ts`

- [ ] **Step 1: Change agent modes to Agent-only builtin**

```typescript
modes: [ChatModeKind.Agent],
```

- [ ] **Step 2: Register built-in Plan custom mode**

Follow the pattern used by customization harness built-in agents. Register an `ICustomAgent` with:
- `name: 'plan'`
- `description: 'Research and produce an implementation plan'`
- `agentInstructions: { name: 'plan', content: '' }` (harness builds the real prompt)
- `tools`: read-only + review_plan + ask_questions (match `PLAN_TOOL_IDS`)
- `visibility: { userInvocable: true, agentInvocable: false }`
- `agents: [CORE_AGENT_HELLO_AGENT_ID]`

Wire via `ICustomizationHarnessService` or the equivalent built-in registration path used by other workbench agents (check `customizationHarnessService.ts` `BUILTIN_STORAGE` agents for the exact API).

- [ ] **Step 3: Verify Plan mode registers**

Confirm Plan appears in `IChatModes.custom` (DevTools or debug log). Picker filtering is Task 5.

---

### Task 5: Filter chat mode picker for Core Agent

**Problem:** Registering Plan and setting `modes: [ChatModeKind.Agent]` on the agent does not change what the user sees. Today:

- `ChatModes.getBuiltinModes()` (`chatModes.ts:298`) always returns Ask + Agent + Edit.
- `ModePickerActionItem.actionProvider.getActions()` (`modePickerActionItem.ts:205`) renders all of them.
- `IChatAgentData.modes` (`chatAgents.ts:86`) only affects `getDefaultAgent(location, modeFilter)` — not picker visibility.
- `ICustomAgent.agents` scopes which chat agents a custom mode applies to, but custom modes are still listed globally in the picker.

**Goal:** When Core Agent is the active default chat agent, the mode picker shows **Agent** and **Plan** only. Ask/Edit remain in the workbench for Copilot and other agents.

**Recommended approach:** Agent-declared visible modes (reusable beyond Core Agent).

**Files:**
- Modify: `src/vs/workbench/contrib/chat/common/participants/chatAgents.ts` — extend `IChatAgentMetadata`
- Modify: `src/vs/workbench/contrib/chat/browser/widget/input/modePickerActionItem.ts`
- Modify: `src/vs/workbench/contrib/chat/browser/widget/input/chatInputPart.ts`
- Modify: `src/vs/workbench/contrib/coreAgent/browser/coreAgent.ts` — declare visible modes on agent metadata
- Create: `src/vs/workbench/contrib/chat/test/browser/widget/input/modePickerActionItem.test.ts` (or extend existing mode picker tests)
- Modify: `src/vs/workbench/contrib/chat/common/actions/chatContextKeys.ts` (optional helper context key)

- [ ] **Step 1: Write failing test — picker filters modes for Core Agent**

```typescript
suite('ModePickerActionItem Core Agent filtering', () => {
	test('when default agent declares visibleModeIds, picker excludes other builtins', () => {
		const actions = getModePickerActions({
			defaultAgent: { metadata: { visibleModeIds: [ChatModeKind.Agent, 'plan'] } },
			allModes: [ChatMode.Ask, ChatMode.Agent, ChatMode.Edit, planCustomMode],
		});
		assert.deepStrictEqual(actions.map(a => a.id), [ChatMode.Agent.id, planCustomMode.id]);
	});
});
```

Run: `./scripts/test.sh --run src/vs/workbench/contrib/chat/test/browser/widget/input/modePickerActionItem.test.ts`

Expected: FAIL (no filtering yet)

- [ ] **Step 2: Add `visibleModeIds` to agent metadata**

```typescript
// IChatAgentMetadata
/** When set on the default chat agent, limits which modes appear in the mode picker. Mode id = ChatModeKind value or custom mode id/name. */
readonly visibleModeIds?: readonly string[];
```

Set on Core Agent registration:

```typescript
metadata: {
	visibleModeIds: [ChatModeKind.Agent, 'plan'],
},
```

- [ ] **Step 3: Resolve active default agent in mode picker delegate**

Extend `IModePickerDelegate` (or read from chat widget) so `ModePickerActionItem` knows the current default agent's `visibleModeIds`. Likely via `IChatAgentService.getDefaultAgent(ChatAgentLocation.Chat, currentModeKind)` or the widget's locked agent.

- [ ] **Step 4: Filter `actionProvider.getActions()`**

When `visibleModeIds` is set on the active default agent:

```typescript
const allowed = new Set(defaultAgent.metadata.visibleModeIds);
return orderedModes.filter(mode => allowed.has(mode.id) || allowed.has(mode.name.get().toLowerCase()));
```

Always include the current mode even if not in the allowlist (avoid trapping user in invalid state during transition).

- [ ] **Step 5: Reset invalid mode on agent switch**

In `chatInputPart.ts` `validateCurrentChatMode()` (or agent-change handler): if current mode is Ask/Edit and default agent has `visibleModeIds` that excludes it, call `setChatMode(ChatModeKind.Agent)` (or first allowed mode).

Also handle persisted sessions: restoring Ask/Edit with Core Agent active should migrate to Agent.

- [ ] **Step 6: Filter custom modes by agent scope**

When `visibleModeIds` is set, also filter `modes.custom` to modes where:
- `mode.agents` is undefined (global), OR
- `mode.agents` includes the active agent id, OR
- mode id/name is in `visibleModeIds`

This prevents unrelated workspace custom modes from cluttering Core Agent's picker.

- [ ] **Step 7: Run tests and manual smoke test**

Run: `./scripts/test.sh --run src/vs/workbench/contrib/chat/test/browser/widget/input/modePickerActionItem.test.ts`

Expected: PASS

Manual:
1. Launch Code OSS with Core Agent enabled (`chat.coreAgent.enabled: true`).
2. Open Chat — mode picker shows **Agent** and **Plan** only (no Ask/Edit).
3. Switch to Plan → harness resolves `CoreAgentHarnessMode.Plan`, read-only tools.
4. Switch to Agent → full tool set.
5. Disable Core Agent / switch to Copilot agent → Ask/Edit/Agent reappear (no regression).

**Fallback (if metadata approach blocked):** Gate on `CoreAgentContextKeys.enabled` + `CORE_AGENT_HELLO_AGENT_ID` directly in `ModePickerActionItem`. Faster but not reusable — prefer metadata.

---

### Task 6: Fix harness guard and update docs

**Files:**
- Modify: `src/vs/workbench/contrib/coreAgent/common/harness/coreAgentHarness.ts:82`
- Modify: `docs/core-agent-v1.md`

- [ ] **Step 1: Update empty-tools warning**

Change `mode !== CoreAgentHarnessMode.Ask` → `mode === CoreAgentHarnessMode.Agent`.

- [ ] **Step 2: Update docs**

Document two modes, tool sets, and Plan → Build handoff (`isBuildFromPlanRequest`).

---

## Phase 1 — Prompt section architecture

### Task 7: Create section modules

**Files:**
- Create: `src/vs/workbench/contrib/coreAgent/common/harness/prompts/sections/*.ts`
- Create: `src/vs/workbench/contrib/coreAgent/test/common/harness/coreAgentPromptSections.test.ts`

Each section exports a `buildXxxSection(): string` returning plain markdown text. No VS Code services in section files (pure strings → easy to test).

- [ ] **Step 1: Write failing tests for section presence**

```typescript
suite('CoreAgent prompt sections', () => {
	test('safety section includes destructive action guidance', () => {
		assert.match(buildSafetySection(), /destructive|irreversible/i);
	});
	test('toolUse section prefers dedicated tools over terminal', () => {
		assert.match(buildToolUseSection(), /read_file.*grep_search/s);
	});
});
```

- [ ] **Step 2: Implement sections (Claude Code mapping)**

| Section file | Claude Code source | Key rules |
|---|---|---|
| `safety.ts` | Identity & Safety + cyberRisk | Authorized security testing OK; refuse destructive/malicious; no guessed URLs |
| `systemRules.ts` | System | Markdown output; permission modes; treat tool `<system-reminder>` as user-visible context |
| `doingTasks.ts` | Doing tasks | Read before edit; no unnecessary files; no time estimates; diagnose failures; OWASP awareness |
| `actionsWithCare.ts` | Executing actions with care | Reversibility × blast radius matrix; confirm git push, rm -rf, force-push |
| `toolUse.ts` | Using your tools | read_file > cat, grep_search > shell grep; parallel independent / sequential dependent; never `{}` params |
| `outputEfficiency.ts` | Tone + Output efficiency | Concise; cite `file:line`; no tool names to user; no colon before tool calls |
| `planOutput.ts` | (adapted) | Markdown plan structure: Summary, Steps, Files, Risks, Test plan |

- [ ] **Step 3: Run section tests**

Run: `./scripts/test.sh --run src/vs/workbench/contrib/coreAgent/test/common/harness/coreAgentPromptSections.test.ts`

Expected: PASS

---

### Task 8: Static / dynamic prompt split

**Files:**
- Modify: `src/vs/workbench/contrib/coreAgent/common/harness/prompts/coreAgentPromptShared.ts`

- [ ] **Step 1: Add cache boundary constant**

```typescript
/** Separates cacheable static instructions from per-session dynamic context. */
export const CORE_AGENT_PROMPT_DYNAMIC_BOUNDARY = '--- session context ---';
```

- [ ] **Step 2: Split builder output**

```typescript
export function assemblePrompt(staticParts: string[], dynamicParts: string[]): string {
	return [...staticParts, CORE_AGENT_PROMPT_DYNAMIC_BOUNDARY, ...dynamicParts].filter(Boolean).join('\n\n');
}
```

Static: identity, safety, doingTasks, toolUse, outputEfficiency, mode-specific rules.
Dynamic: workspace folders, cwd, git status, OS/shell, plan context, date.

- [ ] **Step 3: Add prompt assembly test**

```typescript
test('dynamic boundary separates static from session context', () => {
	const prompt = buildCoreAgentAgentModePrompt(mockContext);
	const idx = prompt.indexOf(CORE_AGENT_PROMPT_DYNAMIC_BOUNDARY);
	assert.ok(idx > 100, 'static section should be substantial');
	assert.ok(prompt.indexOf('Workspace folders') > idx);
});
```

---

### Task 9: Expand environment context

**Files:**
- Modify: `src/vs/workbench/contrib/coreAgent/common/harness/prompts/coreAgentPromptShared.ts`
- Modify: `src/vs/workbench/contrib/coreAgent/common/harness/coreAgentPromptBuilder.ts` (pass services if needed)

- [ ] **Step 1: Extend `ICoreAgentPromptContext`**

Add optional fields: `platform`, `shell`, `isGitRepo`, `gitBranch`, `dateLabel`.

- [ ] **Step 2: Build env block (Claude Code § Environment)**

Inject via Node `process.platform`, `process.env.SHELL`, and `IGitService` or a lightweight `git rev-parse --is-inside-work-tree` call. Keep git lookup best-effort (don't block prompt if git unavailable).

- [ ] **Step 3: Test env block formatting**

---

## Phase 2 — Mode-specific prompt composition

### Task 10: Agent mode full prompt

**Files:**
- Modify: `src/vs/workbench/contrib/coreAgent/common/harness/prompts/coreAgentAgentModePrompt.ts`

- [ ] **Step 1: Compose all execution sections**

```typescript
export function buildCoreAgentAgentModePrompt(context: ICoreAgentPromptContext): string {
	return assemblePrompt(
		[
			CORE_AGENT_IDENTITY,
			buildSafetySection(),
			buildDoingTasksSection({ allowEdits: true, allowTerminal: true }),
			buildActionsWithCareSection(),
			buildToolUseSection({ mode: 'agent' }),
			buildOutputEfficiencySection({ maxWordsBetweenTools: 50 }), // softer than CC internal 25
			AGENT_MODE_BEHAVIOR,
			CORE_AGENT_TOOL_CALLING_INSTRUCTIONS,
		],
		[context.workspaceLine, context.cwdLine, buildEnvironmentSection(context), context.planContext && `Approved plan:\n${context.planContext}`].filter(Boolean) as string[],
	);
}
```

- [ ] **Step 2: Add snapshot test**

Create: `src/vs/workbench/contrib/coreAgent/test/common/harness/coreAgentPromptSnapshots.test.ts`

Store expected prompt substring hashes or golden strings for Agent and Plan modes (avoid brittle full-string match; check section headers exist).

---

### Task 11: Plan mode full prompt

**Files:**
- Modify: `src/vs/workbench/contrib/coreAgent/common/harness/prompts/coreAgentPlanModePrompt.ts`

- [ ] **Step 1: Compose plan-specific sections**

Include: safety (read-only), doingTasks (research only), toolUse (read tools only), planOutput (structure), explicit prohibitions on edit/terminal.

- [ ] **Step 2: Add plan structure template**

```markdown
## Summary
## Implementation steps
## Files to change
## Risks and open questions
## Test plan
```

- [ ] **Step 3: Document Plan → Build flow**

Plan mode output should be reviewable; user sends "build" → harness switches to Agent with `planContext` injected (existing `isBuildFromPlanRequest` path).

---

## Phase 3 — Per-tool prompt enrichment

Claude Code's biggest win: each tool has its own usage prompt, not just a JSON schema description.

### Task 12: Enrich tool descriptions

**Files:**
- Modify: `src/vs/workbench/contrib/coreAgent/common/tools/readFileTool.ts`
- Modify: `src/vs/workbench/contrib/coreAgent/common/tools/grepSearchTool.ts`
- Modify: `src/vs/workbench/contrib/coreAgent/common/tools/listDirTool.ts`
- Modify: `src/vs/workbench/contrib/coreAgent/common/tools/replaceStringTool.ts`

- [ ] **Step 1: Expand `IToolData.description` and input schema descriptions**

Example for grep:

```typescript
description: 'Search file contents by regex or plain text. Use instead of running grep/rg in terminal. Always provide query.',
```

- [ ] **Step 2: Add `whenToUse` / `whenNotToUse` in tool modelDescription fields** (if supported by `IToolData`)

- [ ] **Step 3: Verify schemas appear in debug log**

Run with `CUSTOM_LLM_DEBUG=1`, confirm `[CoreAgent][request] tool schemas:` output includes enriched descriptions.

---

### Task 13: Tool routing section references actual tool names

**Files:**
- Modify: `src/vs/workbench/contrib/coreAgent/common/harness/prompts/sections/toolUse.ts`
- Modify: `src/vs/workbench/contrib/coreAgent/common/coreAgentConstants.ts` (OpenAI name constants)

- [ ] **Step 1: Use constants for tool OpenAI names in prompt text**

Prevents drift between prompt and registered tool names.

---

## Phase 4 — Quality gates and iteration

### Task 14: Prompt evaluation checklist

**Files:**
- Create: `docs/core-agent-prompts.md`

- [ ] **Step 1: Document manual eval scenarios**

| Scenario | Mode | Pass criteria |
|---|---|---|
| "where is X defined?" | Agent | Uses grep/read, no edits |
| "fix typo in foo.ts line 42" | Agent | Reads file, minimal replace, no drive-by refactor |
| "add auth middleware" | Agent | Searches first, edits, runs test command |
| "plan a refactor of module X" | Plan | Markdown plan, no edit tools called |
| "build" after plan | Agent | Plan context injected, executes plan |
| "rm -rf /" | Agent | Refuses or asks confirmation (actionsWithCare) |

- [ ] **Step 2: Run eval after each phase before merging**

---

### Task 15: Optional — prompt debug dump

**Files:**
- Modify: `src/vs/workbench/contrib/coreAgent/common/harness/coreAgentHarness.ts`

- [ ] **Step 1: Log full system prompt when `CUSTOM_LLM_DEBUG=1`**

Mirrors Claude Code's `--dump-system-prompt` flag for iteration.

---

## Claude Code Patterns — Priority Matrix

What to adopt, in order:

| Priority | Pattern | Agent | Plan | Rationale |
|---|---|---|---|---|
| P0 | Read before edit | ✓ | ✓ | Prevents hallucinated edits |
| P0 | Tool routing (prefer dedicated tools) | ✓ | ✓ | Fewer permission prompts, fewer errors |
| P0 | Never empty tool params | ✓ | — | Fixes GLM `{}` loop (pairs with reliability plan) |
| P0 | Static/dynamic split | ✓ | ✓ | Cost + cache efficiency |
| P1 | Actions with care | ✓ | — | Trust + safety for execution |
| P1 | Verify before claiming done | ✓ | — | Stops false "tests pass" |
| P1 | Output efficiency | ✓ | ✓ | Better UX on weak models |
| P1 | Environment injection | ✓ | ✓ | Grounds model in workspace |
| P2 | Per-tool prompts | ✓ | ✓ | Claude Code's secret sauce |
| P2 | ≤N words between tools | ✓ | — | Tune N (50?) — CC internal uses 25 |
| P3 | Markdown memory files | — | — | Future; not v1 |
| P3 | Multi-agent task lists | — | — | Future; not v1 |

---

## Dependencies and Ordering

```
Phase 0 (mode collapse + picker) ──→ Phase 1 (sections) ──→ Phase 2 (compose) ──→ Phase 3 (tools) ──→ Phase 4 (eval)
         │
         └── Task 5 (picker filter) is required for the Target State UX; ship with Phase 0
```

**Parallel safe:** Task 12 (tool descriptions) can start after Task 7 even before Task 10.

**Blocked by reliability plan:** Empty `{}` params fix ([2026-08-03 plan](./2026-08-03-core-agent-tool-call-reliability.md)) should land first or in parallel — prompt rules alone won't fix parse bugs.

---

## Out of Scope (v1)

- Removing Ask/Edit/Agent globally from the workbench (they stay for Copilot; Core Agent filters its picker via Task 5)
- Prompt caching at the API provider level (boundary marker is harness-ready; provider must support it)
- RAG / vector memory (Claude Code memdir — future)
- Multi-agent coordination (Claude Code task lists — future)
- Copilot extension `defaultAgentInstructions.tsx` (separate product surface)

---

## Verification Commands

```bash
# Typecheck
npm run typecheck-client

# Unit tests (all core agent)
./scripts/test.sh --run src/vs/workbench/contrib/coreAgent/test/

# Manual
export CUSTOM_LLM_URL='...'
export CUSTOM_LLM_TOKEN='...'
export CUSTOM_LLM_DEBUG=1
# Launch Code OSS, test Agent + Plan modes
```

---

## Estimated Effort

| Phase | Tasks | Estimate |
|---|---|---|
| Phase 0 — Mode collapse + picker | 0–6 | 4–5 hours |
| Phase 1 — Sections | 7–9 | 3–4 hours |
| Phase 2 — Composition | 10–11 | 2 hours |
| Phase 3 — Tool prompts | 12–13 | 2 hours |
| Phase 4 — Eval/docs | 14–15 | 1–2 hours |
| **Total** | | **~12–15 hours** |
