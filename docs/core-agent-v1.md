# Core Agent V1 (workbench)

Minimal in-core chat path that uses an OpenAI-compatible endpoint without the GitHub Copilot Chat extension.

## Prerequisites

- Desktop Code OSS build (Electron).
- Environment variables (same as the earlier custom-LLM spike):
  - `CUSTOM_LLM_URL` — full chat-completions URL (for example OpenRouter or a local proxy).
  - `CUSTOM_LLM_TOKEN` — bearer token for the endpoint.
- Setting: `"chat.coreAgent.enabled": true` (default is `true` in this fork). This is **not** `chat.coreAgent` — use the full key.

## Launch without Copilot extension

1. Do **not** use the “Launch Copilot Extension” debug configuration for this flow.
2. Launch **Code OSS** from sources (standard workbench launch).
3. Optional: use `product.overrides.json` at the repo root without bundling Copilot if you want a Copilot-free product layout.

Export env vars before starting VS Code (or inject them via your shell profile / launch config):

```bash
export CUSTOM_LLM_URL='https://your-endpoint/v1/chat/completions'
export CUSTOM_LLM_TOKEN='your-token'
```

## Modes

Core Agent exposes two chat modes in the mode picker:

| Mode | Tools | Purpose |
|------|-------|---------|
| **Agent** | read, grep, list_dir, replace_string, terminal, todo, ask_questions | Questions, edits, and autonomous coding tasks |
| **Plan** | read, grep, list_dir, review_plan, ask_questions | Research-only planning — no edits or terminal |

Legacy Ask/Edit builtin modes route to the Agent harness for backward compatibility.

### Plan → Build handoff

1. Switch to **Plan** mode and ask for an implementation plan.
2. Review the markdown plan in chat.
3. Send `build` (or `build plan` / `implement the plan`) to switch to Agent mode with the plan injected as context.

## Manual hello-world

1. Open the **Chat** view.
2. Confirm the mode picker shows **Agent** and **Plan**.
3. Select **Agent** mode.
4. Confirm the model picker shows **Core Agent** / `core-agent` vendor.
5. Send `hello` and verify a streamed (or single-chunk) model reply appears.

## Automated testing

For agent-driven feature verification without Copilot auth:

1. Export `CUSTOM_LLM_*` (see `.env.local.example`).
2. Run `npm run smoke:core-agent` — confirms launch + chat + model reply.
3. Use `"$LAUNCH"` (no flags) for custom `@playwright/cli` scenarios.
4. Run `npm run test:launch-skill` before changing launch scripts.

See `docs/superpowers/plans/2026-08-07-launch-feature-testing-pipeline.md` for the full pipeline plan.

## Troubleshooting

- **Enter does nothing in the input**: usually the chat was blocking send because no model was registered (missing env vars). With `chat.coreAgent.enabled`, the Core Agent model appears even before credentials are set; export `CUSTOM_LLM_*` before launch for actual replies.
- **Sign-in / setup UI**: with `chat.coreAgent.enabled` true, Copilot setup is skipped; if you still see a welcome overlay, reload the window after setting env vars.
- **HTTP errors**: verify URL and token; non-streaming fallback runs automatically if streaming fails.
- **Copilot extension still wins**: disable or do not launch `GitHub.copilot-chat`; extension default agents take precedence over core agents when Copilot is active.
- **Mode picker still shows Ask/Edit**: Reload after enabling Core Agent and recompiling. The picker reads `metadata.visibleModeIds` from the **default** chat agent; Core Agent must win over Copilot (`getDefaultAgent` prefers Core Agent when `chat.coreAgent.enabled` is true). If you still see Ask/Edit/Agent, confirm `"chat.coreAgent.enabled": true` and check the log for `[CoreAgent] Default chat agent registered`.

## Architecture entry points

- Mode gate: `src/vs/workbench/services/chat/common/coreAgentMode.ts`
- Contribution: `src/vs/workbench/contrib/coreAgent/electron-browser/coreAgent.contribution.ts`
- LM provider: `src/vs/workbench/contrib/coreAgent/electron-browser/coreAgentLmProvider.ts`
- Harness + prompts: `src/vs/workbench/contrib/coreAgent/common/harness/`
- Plan custom mode: `src/vs/workbench/contrib/coreAgent/common/coreAgentCustomModes.ts`
- Mode picker filter: `src/vs/workbench/contrib/chat/browser/widget/input/modePickerModeFilter.ts`
