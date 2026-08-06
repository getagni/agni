# Core Agent Tool Call Reliability Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make Core Agent tool calling work reliably across OpenAI-compatible providers (OpenRouter, GLM, Claude-via-proxy, etc.) by fixing streaming parse gaps, normalizing provider-specific tool-call shapes, and adding harness-level safety nets so empty/malformed parameters never cause infinite loops.

**Architecture:** Introduce a single **tool-call normalization layer** (`coreAgentToolCallParser.ts`) that all SSE/non-streaming paths feed through. Fix the streaming gate bug so partial deltas are always accumulated. Add harness **circuit breakers** and clearer tool error messages as last-resort safety nets. Capture real provider fixtures before/after each fix.

**Out of scope for v1:** Parameter repair / inferring tool args from the user message (e.g. guessing `grep_search` query from "hiking"). Too error-prone; fix the parse pipeline instead.

**Tech Stack:** TypeScript, VS Code workbench (`coreAgent` module), OpenAI Chat Completions API (via OpenRouter), unit tests via `scripts/test.sh`.

---

## Problem Summary

Observed failure (OpenRouter `z-ai/glm-4.7`):

```
{role:assistant tool_calls:[grep_search({})]}
{role:tool id:call_3a8b content:"Missing required parameter \"query\"..."}
... repeats until max iterations (25)
```

The `{}` appears in **our stored assistant messages**, meaning parameters are lost **before** tool invocation — not a grep-tool bug.

### Confirmed bugs (still present after object-args fix)

| # | Bug | Location | Impact |
|---|-----|----------|--------|
| 1 | **Streaming deltas gated on complete tool calls** | `electron-browser/openAiChatCompletions.ts:170` | Incremental SSE chunks (args-only, name-only, no `id` yet) are **silently dropped** because `parseToolCallDeltas` only runs inside `if (parts.toolCalls.length > 0)`, and `parseToolCalls` requires a complete `id` + `function.name`. |
| 2 | **Remainder line ignores tool calls** | `electron-browser/openAiChatCompletions.ts:191-204` | Final partial SSE line processes text only; tool calls in remainder are lost. |
| 3 | **`parseToolCalls` requires strict OpenAI shape** | `common/openAiChatCompletions.ts:196-223` | Skips tool calls with top-level `name`/`arguments`, missing `function` wrapper, or missing `id` on partial chunks. |
| 4 | **Accumulator blindly concatenates serialized objects** | `OpenAiStreamingToolCallAccumulator.applyDeltas` | If provider re-sends full object each chunk (cumulative style), `+=` produces invalid JSON → `normalizeToolParameters` → `{}`. |
| 5 | **No final `message.tool_calls` merge in streaming** | streaming loop | Some providers emit complete args only on a final chunk with `choices[0].message.tool_calls`, not `delta`. Fallback exists but is unreachable when earlier chunks never enter the tool block (bug #1). |

### Already fixed (verify stays green)

- Object-style `function.arguments` / `function.input` / `function.parameters` in deltas and non-streaming responses.
- Tool parameter validation in all core tools (no throws on `{}`).
- `ensureToolCallIds` for stable tool_call_id in history.

### Likely contributing factors (model/provider)

- OpenRouter GLM may stream tool metadata and args across many chunks without `id` on every chunk.
- After repeated `{}` errors in history, model may learn to repeat empty calls.
- Tool schemas may need richer descriptions/examples for weaker models.

---

## Phase 0 — Diagnose with raw fixtures (do this first)

### Task 0: Capture provider SSE fixtures

**Files:**
- Create: `src/vs/workbench/contrib/coreAgent/test/fixtures/toolCalls/openrouter-glm-4.7-grep.jsonl`
- Modify: `src/vs/workbench/contrib/coreAgent/electron-browser/coreAgentLmProvider.ts`
- Modify: `src/vs/workbench/contrib/coreAgent/electron-browser/openAiChatCompletions.ts`

- [ ] **Step 1: Add raw SSE recording under existing debug flag**

When `CUSTOM_LLM_DEBUG=1` (via existing `isCustomLlmDebugEnabled()`), log every SSE `data:` payload that contains `tool_calls` (full JSON, not truncated):

```typescript
// In createStreamingSseLanguageModelResponse, after parsing each data line:
if (data.includes('tool_calls')) {
  debugLog?.(`[CoreAgent][stream][raw] ${data}`);
}
```

Reuse the existing `debugLog` callback already passed when `isCustomLlmDebugEnabled()` is true — no new env var or debug level.

- [ ] **Step 2: Reproduce and save fixture**

Run Core Agent with: `"where have i written about hiking"` (Agent mode, grep available).

Save 10–20 raw SSE lines from DevTools → `[CoreAgent][stream][raw]` into the fixture file (one JSON object per line).

- [ ] **Step 3: Write fixture replay test (initially failing)**

Create: `src/vs/workbench/contrib/coreAgent/test/electron-browser/openAiChatCompletions.fixtures.test.ts`

```typescript
test('openrouter glm grep fixture produces query parameter', () => {
  const lines = readFixtureLines('openrouter-glm-4.7-grep.jsonl');
  const toolCalls = replaySseToolCalls(lines); // new helper
  assert.ok(toolCalls.length >= 1);
  assert.deepStrictEqual(JSON.parse(toolCalls[0]!.function.arguments), { query: expect.stringMatching(/hiking/i) });
});
```

- [ ] **Step 4: Run test — expect FAIL**

```bash
./scripts/test.sh --run src/vs/workbench/contrib/coreAgent/test/electron-browser/openAiChatCompletions.fixtures.test.ts
```

---

## Phase 1 — Fix streaming parser (highest priority)

### Task 1: Always process `delta.tool_calls`

**Files:**
- Modify: `src/vs/workbench/contrib/coreAgent/electron-browser/openAiChatCompletions.ts:160-187`
- Modify: `src/vs/workbench/contrib/coreAgent/electron-browser/coreAgentLmProvider.ts:185-203` (same pattern in `_responseFromSseBody`)
- Test: `src/vs/workbench/contrib/coreAgent/test/electron-browser/openAiChatCompletions.streaming.test.ts` (create)

- [ ] **Step 1: Write failing test — args-only delta without id**

```typescript
test('streaming processes args-only delta when parseToolCalls would skip', () => {
  const events = [
    '{"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","function":{"name":"grep_search","arguments":""}}]}}]}',
    '{"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"{\\"query\\":\\"hiking\\"}"}}]}}]}',
  ];
  const calls = replaySseToolCalls(events);
  assert.deepStrictEqual(JSON.parse(calls[0]!.function.arguments), { query: 'hiking' });
});
```

- [ ] **Step 2: Replace gated block with unconditional delta parsing**

```typescript
// BEFORE (broken):
if (parts.toolCalls.length > 0) {
  const deltas = parseToolCallDeltas(...delta?.tool_calls);
  ...
}

// AFTER:
let parsed: { choices?: { delta?: { tool_calls?: unknown }; message?: { tool_calls?: unknown } }[] };
try { parsed = JSON.parse(data); } catch { parsed = {}; }
const choice = parsed.choices?.[0];

const deltaToolCalls = parseToolCallDeltas(choice?.delta?.tool_calls);
if (deltaToolCalls.length > 0) {
  toolCallAccumulator.applyDeltas(deltaToolCalls);
}

// Final-chunk fallback: message.tool_calls (complete calls)
const messageToolCalls = parseToolCalls(choice?.message?.tool_calls);
if (messageToolCalls.length > 0) {
  for (let i = 0; i < messageToolCalls.length; i++) {
    toolCallAccumulator.applyDeltas([{
      index: i,
      id: messageToolCalls[i]!.id,
      type: 'function',
      function: messageToolCalls[i]!.function,
    }]);
  }
}
```

- [ ] **Step 3: Fix remainder-line handler** — apply same tool-call parsing to `lineRemainder` branch (lines 191–204).

- [ ] **Step 4: Run tests — expect PASS**

- [ ] **Step 5: Commit**

```bash
git commit -m "fix(coreAgent): process tool call deltas on every SSE chunk"
```

---

## Phase 2 — Robust tool-call shape normalizer

### Task 2: Extract `coreAgentToolCallParser.ts`

**Files:**
- Create: `src/vs/workbench/contrib/coreAgent/common/coreAgentToolCallParser.ts`
- Modify: `src/vs/workbench/contrib/coreAgent/common/openAiChatCompletions.ts` (delegate to parser)
- Test: `src/vs/workbench/contrib/coreAgent/test/common/coreAgentToolCallParser.test.ts`

- [ ] **Step 1: Write tests for all known provider shapes** ✅ (see `coreAgentToolCallParser.test.ts`)

Test cases (each → `{ name, id, arguments: string }`):

| Case | Input shape |
|------|-------------|
| OpenAI standard | `{ id, function: { name, arguments: string } }` |
| OpenAI object args | `{ id, function: { name, arguments: { query: "x" } } }` |
| Anthropic-style input | `{ id, function: { name, input: { query: "x" } } }` |
| Top-level name/args | `{ id, name: "grep_search", arguments: { query: "x" } }` |
| Partial delta (index only) | `{ index: 0, function: { arguments: "{\"" } }` |
| Missing id (generate stable) | `{ index: 0, function: { name: "grep_search", arguments: "{}" } }` |
| Cumulative object re-send | two deltas both `{ arguments: { query: "x" } }` → same result, not concatenated garbage |

- [ ] **Step 2: Implement `normalizeToolCallItem()`** ✅ (`coreAgentToolCallParser.ts`)

Logic:
1. Resolve `index` (explicit or array position).
2. Resolve `id` from `id`, `tool_call_id`, or leave undefined for accumulator.
3. Resolve `name` from `function.name`, top-level `name`, or `function.tool_name`.
4. Resolve args via existing `extractToolCallArgumentsFromFunction` **plus** top-level `arguments`/`input`/`parameters`.
5. Export `parseToolCallDeltas` and `parseToolCalls` as thin wrappers.

- [ ] **Step 3: Relax `parseToolCalls` id requirement** ✅ (synthesizes `coreagent_call_${index}`)

- [ ] **Step 4: Delegate `openAiChatCompletions.ts` to parser** ✅

- [ ] **Step 5: Run all parser tests — expect PASS**

- [ ] **Step 6: Commit**

---

## Phase 3 — Smarter accumulator

### Task 3: Fix `OpenAiStreamingToolCallAccumulator`

**Files:**
- Modify: `src/vs/workbench/contrib/coreAgent/common/openAiChatCompletions.ts` (`OpenAiStreamingToolCallAccumulator`)
- Test: extend `openAiChatCompletions.test.ts`

- [ ] **Step 1: Write failing test — cumulative object args**

Two deltas with identical object args should not double-concatenate.

- [ ] **Step 2: Implement smart merge in `applyDeltas`**

```typescript
if (delta.function?.arguments !== undefined) {
  const incoming = delta.function.arguments;
  if (incoming.startsWith('{') && entry.arguments.startsWith('{')) {
    // Both look like complete JSON objects — replace (cumulative provider), don't append
    try {
      JSON.parse(incoming);
      entry.arguments = incoming;
    } catch {
      entry.arguments += incoming; // partial JSON string fragment
    }
  } else {
    entry.arguments += incoming; // standard OpenAI incremental strings
  }
}
```

- [ ] **Step 3: Parse and validate on `getCompletedToolCalls`**

Before returning, attempt `JSON.parse(entry.arguments)`. On failure:
- Log warning when `CUSTOM_LLM_DEBUG=1`.
- Leave malformed args as-is; downstream tool validation returns a structured error to the model.

- [ ] **Step 4: Run tests — expect PASS**

- [ ] **Step 5: Commit**

---

## Phase 4 — Harness resilience

### Task 4: Circuit breaker for repeated failures

**Files:**
- Modify: `src/vs/workbench/contrib/coreAgent/common/harness/coreAgentHarness.ts`
- Modify: `src/vs/workbench/contrib/coreAgent/common/harness/coreAgentHarnessTypes.ts` (add option)

- [ ] **Step 1: Detect repeated identical failing calls**

Track `(toolName, paramsHash, errorPrefix)` across iterations. If same error ≥ 3 times:
- Stop loop early.
- Inject a system/user nudge message: *"Tool X failed repeatedly with empty parameters. Respond with text explaining what you need."*
- Return partial result instead of burning 25 iterations.

- [ ] **Step 2: Test with mock LM that always returns `grep_search({})`**

- [ ] **Step 3: Commit**

### Task 5: Richer tool error messages for the model

**Files:**
- Modify: all tools in `src/vs/workbench/contrib/coreAgent/common/tools/`
- Modify: `grepSearchTool.ts` as template

- [ ] **Step 1: Change error format to include schema hint**

Instead of:
> Missing required parameter "query".

Return:
> Missing required parameter "query". Expected: `grep_search({ "query": "search term", "isRegexp": false })`. Example: `grep_search({ "query": "hiking" })`.

- [ ] **Step 2: Commit**

---

## Phase 5 — Request-side improvements

### Task 6: Stronger tool schemas and prompts

**Files:**
- Modify: `src/vs/workbench/contrib/coreAgent/common/tools/grepSearchTool.ts` (and siblings)
- Modify: `src/vs/workbench/contrib/coreAgent/common/harness/coreAgentPromptBuilder.ts`

- [ ] **Step 1: Add JSON examples to `modelDescription`**

```typescript
modelDescription: 'Search workspace text. REQUIRED: non-empty "query" string. Example call: grep_search({"query":"authentication"})',
```

- [ ] **Step 2: Add tool-calling instructions to system prompt (Agent mode only)**

```
When calling tools, always provide all required parameters as JSON.
For grep_search, always include "query" with the exact term to find.
Never call a tool with empty parameters {}.
```

- [ ] **Step 3: Commit**

### Task 7: Provider-aware request options

**Files:**
- Create: `src/vs/workbench/contrib/coreAgent/common/coreAgentProviderProfile.ts`
- Modify: `src/vs/workbench/contrib/coreAgent/common/openAiChatCompletions.ts` (`buildChatCompletionsRequestBody`)
- Modify: `src/vs/workbench/services/chat/common/coreAgentMode.ts`

- [ ] **Step 1: Define provider profiles**

```typescript
interface ICoreAgentProviderProfile {
  id: string;
  matchModel: (modelId: string) => boolean;
  preferNonStreamingToolCalls?: boolean;  // try stream=false first for tool requests
  parallelToolCalls?: boolean;
  extraRequestFields?: Record<string, unknown>;
}
```

Profiles:
- `openrouter-glm` — match `/glm-4/`; `parallel_tool_calls: false` (some GLM versions behave better)
- `openai-default` — no extras
- `generic-openai` — fallback

- [ ] **Step 2: Apply profile in `CoreAgentLmProvider.sendChatRequest`**

Optional: for GLM, retry with `stream: false` when streamed tool calls have empty args (detected post-parse).

- [ ] **Step 3: Commit**

---

## Phase 6 — Observability

### Task 8: Structured tool-call diagnostics

**Files:**
- Modify: `src/vs/workbench/contrib/coreAgent/common/harness/coreAgentHarnessDebug.ts`
- Modify: `src/vs/workbench/contrib/coreAgent/electron-browser/openAiChatCompletions.ts`

- [ ] **Step 1: Log parse pipeline stages (`CUSTOM_LLM_DEBUG=1`)**

```
[CoreAgent][parse] sse#42 deltaToolCalls=1 → accumulated args='{"query":"hiking"}' → normalized={query:hiking}
[CoreAgent][parse] sse#42 WARNING: args empty after 15 chunks, finish_reason=tool_calls
```

- [ ] **Step 2: Log outgoing tool definitions count + names on each request** (already partial — extend with schema `required` fields).

- [ ] **Step 3: Commit**

---

## Phase 7 — Test matrix (run before calling done)

- [ ] Unit: all tests in `test/browser/openAiChatCompletions.test.ts`
- [ ] Unit: new `coreAgentToolCallParser.test.ts`
- [ ] Unit: new streaming + fixture tests
- [ ] Unit: `grepSearchTool.test.ts`, `coreAgentHarness.test.ts`
- [ ] Integration (manual): OpenRouter `z-ai/glm-4.7` — "where have i written about hiking"
- [ ] Integration (manual): OpenRouter `openai/gpt-4o-mini` — same query (regression)
- [ ] Integration (manual): non-streaming fallback path (force `stream: false`)
- [ ] Edge: multi-tool call in one response
- [ ] Edge: tool call mid-conversation with prior failed `{}` history (fresh session vs poisoned history)

```bash
npm run compile-client
./scripts/test.sh --run src/vs/workbench/contrib/coreAgent/test/
```

---

## Phase 9 — Display tool calls in chat UI

Core Agent tools run successfully today but are **invisible** in the chat window. Investigation shows:

1. **`invokeTool` already appends `ChatToolInvocation` to the session** when `IToolInvocation.context.sessionResource` is set (harness passes this today).
2. **All core tools set `presentation: ToolInvocationPresentation.Hidden`** in `prepareToolInvocation`, which tells `chatListRenderer` to suppress the tool part via `IChatToolInvocation.isEffectivelyHidden()`.

So the plumbing exists — we are explicitly hiding the UI.

### Task 9: Make core tool invocations visible

**Files:**
- Modify: `src/vs/workbench/contrib/coreAgent/common/tools/grepSearchTool.ts`
- Modify: `src/vs/workbench/contrib/coreAgent/common/tools/readFileTool.ts`
- Modify: `src/vs/workbench/contrib/coreAgent/common/tools/listDirTool.ts`
- Modify: `src/vs/workbench/contrib/coreAgent/common/tools/replaceStringTool.ts`
- Test: manual — run Agent mode query that triggers grep/read

- [ ] **Step 1: Remove `ToolInvocationPresentation.Hidden` from core tools**

Either omit `presentation` (default visible) or use `HiddenAfterComplete` if we only want a collapsed “done” state:

```typescript
return {
  invocationMessage: localize('coreAgent.grepSearch.invocation', 'Searching for "{0}"', label),
  pastTenseMessage: localize('coreAgent.grepSearch.pastTense', 'Searched for "{0}"', label),
  // presentation omitted → visible in chat
};
```

- [ ] **Step 2: Verify `invokeTool` targets the correct chat request**

`LanguageModelToolsService.invokeTool` currently resolves `request = model?.getRequests().at(-1)`. Confirm this matches the in-flight Core Agent request (harness passes `chatRequestId`). If not, fix lookup to prefer `dto.chatRequestId` — otherwise tool parts may attach to the wrong request or be dropped.

- [ ] **Step 3: Manual test checklist**

Run in Agent mode with Core Agent:
- Grep query → see “Searching for …” progress part, then “Searched for …” when complete
- Read file → see file path in invocation message
- Failed tool (empty params) → see error state in tool part, not silent failure

- [ ] **Step 4: Commit**

### Task 10 (optional): Streaming tool-call preview in chat

**Files:**
- Modify: `src/vs/workbench/contrib/coreAgent/common/harness/coreAgentHarness.ts`
- Modify: `src/vs/workbench/contrib/coreAgent/electron-browser/openAiChatCompletions.ts`

If we want tool rows to appear **while the model is still streaming** (before `invokeTool`):

- [ ] Call `languageModelToolsService.beginToolCall({ force: true, toolCallId, toolId, sessionResource, chatRequestId })` when a tool_use part first arrives from the LM stream
- [ ] Call `updateToolStream(toolCallId, partialParameters)` as args accumulate in SSE
- [ ] Existing `invokeTool` will transition the pending invocation from Streaming → Executing

This is optional for v1 — removing `Hidden` alone makes tools visible once execution starts.

---

## Phase 8 — Optional hardening (if still flaky)

- [ ] **Non-streaming first for tool turns:** When `openAiTools.length > 0`, try `stream: false` first on providers with known streaming issues; stream only for final text-only response.
- [ ] **OpenRouter `provider` routing:** Add `provider: { sort: 'latency' }` or Exacto routing for tool-heavy requests (OpenRouter-specific body field).
- [ ] **Anthropic Messages API adapter:** Separate code path if you add non-OpenAI endpoints later (out of scope unless needed).

---

## File map

```
src/vs/workbench/contrib/coreAgent/
├── common/
│   ├── coreAgentToolCallParser.ts          NEW — canonical parse/normalize
│   ├── coreAgentProviderProfile.ts         NEW — per-model request tweaks
│   ├── openAiChatCompletions.ts            MODIFY — delegate parsing, fix accumulator
│   ├── harness/
│   │   ├── coreAgentHarness.ts             MODIFY — circuit breaker, optional streaming UI
│   │   └── coreAgentHarnessDebug.ts        MODIFY — richer logs
│   └── tools/*.ts                          MODIFY — visible presentation, better error messages
├── electron-browser/
│   ├── openAiChatCompletions.ts            MODIFY — fix streaming gate (Task 1)
│   └── coreAgentLmProvider.ts              MODIFY — raw SSE logging, provider profiles
└── test/
    ├── fixtures/toolCalls/                 NEW — real SSE captures
    ├── common/coreAgentToolCallParser.test.ts
    └── electron-browser/openAiChatCompletions.streaming.test.ts
```

---

## Expected outcome

After Phase 1–3 alone, the OpenRouter GLM hiking query should produce:

```
[CoreAgent][harness] iteration 1 model tool calls: grep_search({"query":"hiking"})
```

If the model truly sends no args (confirmed via Phase 0 fixtures), Phase 4 circuit breaker + Phase 5 prompts prevent infinite loops; the agent stops early with a clear message instead of burning 25 iterations.

---

## Execution order (recommended)

1. **Phase 0** — capture fixture (15 min) — proves which bug applies
2. **Phase 1** — streaming gate fix (30 min) — likely fixes GLM immediately
3. **Phase 2–3** — normalizer + accumulator (1–2 hr)
4. **Phase 4** — circuit breaker + tool error messages (~45 min)
5. **Phase 5–6** — prompts, provider profiles, observability (~1 hr)
6. **Phase 7** — verification
7. **Phase 9** — show tool calls in chat UI (~30 min; mostly removing `Hidden`)

Total estimate: **3–5 hours** focused work (excluding optional Phase 8 hardening and Task 10 streaming preview).
