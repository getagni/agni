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

## Manual hello-world

1. Open the **Chat** view.
2. Select **Ask** mode.
3. Confirm the model picker shows **Core Agent** / `core-agent` vendor.
4. Send `hello` and verify a streamed (or single-chunk) model reply appears.

## Troubleshooting

- **Enter does nothing in the input**: usually the chat was blocking send because no model was registered (missing env vars). With `chat.coreAgent.enabled`, the Core Agent model appears even before credentials are set; export `CUSTOM_LLM_*` before launch for actual replies.
- **Sign-in / setup UI**: with `chat.coreAgent.enabled` true, Copilot setup is skipped; if you still see a welcome overlay, reload the window after setting env vars.
- **HTTP errors**: verify URL and token; non-streaming fallback runs automatically if streaming fails.
- **Copilot extension still wins**: disable or do not launch `GitHub.copilot-chat`; extension default agents take precedence over core agents when Copilot is active.

## Architecture entry points

- Mode gate: `src/vs/workbench/services/chat/common/coreAgentMode.ts`
- Contribution: `src/vs/workbench/contrib/coreAgent/electron-browser/coreAgent.contribution.ts`
- LM provider: `src/vs/workbench/contrib/coreAgent/electron-browser/coreAgentLmProvider.ts`
- Ask agent: `src/vs/workbench/contrib/coreAgent/browser/coreHelloAgent.ts`
