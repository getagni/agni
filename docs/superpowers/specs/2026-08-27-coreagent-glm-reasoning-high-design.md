# Core Agent GLM OpenRouter reasoning (high)

**Date:** 2026-08-27  
**Status:** Approved for implementation  
**Scope:** Send OpenRouter `reasoning.effort: "high"` on GLM Chat Completions requests so backends actually think  
**Follows:** `2026-08-27-coreagent-thinking-and-status-design.md` (display of native reasoning; this spec only requests it)

## Problem

Core Agent’s OpenRouter GLM profile (`z-ai/glm-5.2`, DeepInfra then CoreWeave) never sends a `reasoning` field. The thinking UI already parses `reasoning` / `reasoning_content` when they arrive. Stall recovery treated native thinking as a non-goal (wrong mechanism, not “never request it”). OpenRouter’s catalog for GLM 5.2 is `default_enabled: true` and `default_effort: "high"`, but some endpoints only emit thinking when the field is explicit.

## Decision

On `OPENROUTER_GLM_PROFILE`, set:

```ts
extraRequestFields: {
  reasoning: { effort: 'high' },
}
```

`buildChatCompletionsRequestBody` already merges `extraRequestFields`. `withCoreAgentProviderOrder` must keep `reasoning` when it adds `provider.order`.

Opus 4.8 and GPT 5.6 Sol are unchanged. Reasoning stays UI-only (not replayed in outbound messages), as in the thinking-UI spec.

Effort is `high` (OpenRouter default for this model). Not `xhigh` / Z.ai max.

## Non-goals

- Effort picker or per-session toggle
- `xhigh` / `max`
- Z.ai-native `thinking` / `reasoning_effort` dual payload
- Sending `reasoning_details` back on later turns
- Using native thinking as the stall mechanism
- Changing Opus / GPT request bodies

## Testing

- GLM profile `extraRequestFields.reasoning` is `{ effort: 'high' }`.
- GLM Chat Completions body includes that object.
- GLM body with default provider order includes both `reasoning` and `provider.order`.
- Opus / GPT bodies omit `reasoning`.
