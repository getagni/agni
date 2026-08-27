# Core Agent Chat Model Picker

**Date:** 2026-08-27
**Status:** Approved; implementing on `coreagent-model-picker`
**Branch / worktree:** `coreagent-model-picker` at `.worktrees/coreagent-model-picker`

## Problem

Workspace chat already has a model dropdown, but Core Agent registers a single model named **Core Agent Model** (`z-ai/glm-5.2`). GLM’s OpenRouter `provider.order` (`deepinfra`, then `coreweave`) is hardcoded on the GLM profile. Users cannot pick Opus or GPT 5.6 Sol, and cannot change backends per model.

## Decision

Hardcoded catalog of three selectable models. Existing chat picker shows their display names and remembers last selection in the widget. GLM 5.2 is the default when nothing is stored.

Per-model OpenRouter provider lists live in a hidden setting. Request build reads that map; missing or empty list omits `provider`. Drop the GLM profile hardcode.

## Catalog

| Display name | API slug | Default |
|---|---|---|
| Opus 4.8 | `anthropic/claude-opus-4.8` | no |
| GPT 5.6 Sol | `openai/gpt-5.6-sol` | no |
| GLM 5.2 | `z-ai/glm-5.2` | yes (`isDefaultForLocation` for Chat) |

Identifiers stay `core-agent/<slug>` so a stored GLM selection still matches.

## Providers

Hidden setting `chat.coreAgent.providerOrder` (`included: false`): map of slug → ordered provider ids.

Default: `{ "z-ai/glm-5.2": ["deepinfra", "coreweave"] }`.

Missing key or empty/invalid list → omit `provider`. Next request picks up changes.

## Request path

`CoreAgentLmProvider.provideLanguageModelChatInfo` returns the catalog. `sendChatRequest` resolves the slug, applies `resolveCoreAgentProviderOrder` onto the existing capability profile, then builds the body. Title generation stays `openai/gpt-4o` and is unaffected unless that slug is in the map.

Unknown stored model → GLM via existing harness fallback.

## Out of scope

Configurable catalog. Full OpenRouter `provider` object (`allow_fallbacks`, etc.). New picker UI. Changing title-generation model.
