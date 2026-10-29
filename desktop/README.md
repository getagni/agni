# Agni desktop

A standalone macOS app: Agni chat on the left, the actual px0 file and diff browser on the right. Tauri uses the system WebView. A bundled Node process hosts the existing harness, and a bundled px0 process serves the active project. Neither VS Code nor an extension host starts.

Inside the desktop app, px0 opens on Files with its inspector closed and does not automatically open the first changed file. Its Git view and diffs remain available when selected. This compact startup behavior is applied only to the embedded pane; standalone px0 keeps its usual defaults.

## Run the built app

From this repository:

```sh
open "desktop/src-tauri/target/release/bundle/macos/Agni.app"
```

Click **Open Project** to add a folder. Opened projects and their tasks appear in the sidebar, which can be hidden from the header. Use **Settings** to enter your complete OpenAI-compatible chat completions endpoint, API token, and default model ID. Choose a model from the composer dropdown for each task; additional model IDs entered in Settings also appear there. **Context size by model** lets you add an exact model ID and its token limit; unlisted models use the 200,000-token default, and conversation summarization starts at 90% of the selected limit. **Agent** mode can edit files and run shell commands; **Read Only** exposes file reading, listing, web search, and questions. Use the stop button to cancel. Projects, tasks, and conversation context are restored after restarting the app. Tokens entered in Settings stay in memory and must be entered again after quitting unless supplied through the launching environment or the project's `.env.local`.

Use the **＋** button in the composer to attach up to four PNG, JPEG, WebP, or GIF images (8 MB total). The harness sends attached images to `qwen/qwen3-vl-8b-instruct` for analysis, then sends that analysis with your message to the selected chat model (GLM 5.3 by default). Both requests use the configured OpenAI-compatible endpoint and token. Images are saved with the desktop conversation; the harness history retains their textual analysis.

Opening a project loads `CUSTOM_LLM_URL`, `CUSTOM_LLM_TOKEN`, `AGENTO11Y_*`, `OTEL_EXPORTER_OTLP_*`, and `FIRECRAWL_API_KEY` from `<project>/.env.local`. Variables already present in the app's environment take precedence, and values entered in Settings take precedence for the current app session. Switching projects changes the project configuration after any active task finishes. The Settings dialog shows whether Grafana is configured for the current project; it does not show or save the telemetry token.

The application is a local development build, not a signed/notarized distribution. The current bundle is for Apple Silicon. Node and px0 are included; development tools used by your project (git, compilers, package managers) still need to be installed.

The desktop checks GitHub Releases for the latest stable version at startup if
24 hours have passed since its last successful check, then repeats every 24
hours while the app stays open. If a newer version exists, a dismissible notice
appears at the bottom left and can open the release page in the browser.
Installing updates in place is not enabled yet; that requires the signed Tauri
updater artifacts and endpoint configuration described below.

## Update signing build variables

The Agni desktop build inherits `TAURI_SIGNING_PRIVATE_KEY` and
`TAURI_SIGNING_PRIVATE_KEY_PASSWORD` from its environment and passes them to the
Tauri CLI. The macOS GitHub Actions workflow maps repository Actions secrets
with those names into the build step. Add them under **Settings → Secrets and
variables → Actions**. The private key must stay out of the repository. The
password can be empty when the signing key was generated without one.

These variables provide the signing credentials to builds; the updater still
needs its public key, updater endpoint, and updater artifact configuration in
`tauri.conf.json` before it can create installable updates.

## Environment configuration and Grafana

To inherit model credentials or Grafana configuration already exported in a terminal, run the executable directly:

```sh
CORE_AGENT_WORKSPACE="$PWD" \
  "desktop/src-tauri/target/release/bundle/macos/Agni.app/Contents/MacOS/core-agent-desktop"
```

The app accepts `CUSTOM_LLM_URL` (complete chat completions URL), `CUSTOM_LLM_TOKEN`, and the existing `AGENTO11Y_ENDPOINT`, `AGENTO11Y_AUTH_TOKEN`, `AGENTO11Y_AUTH_TENANT_ID`, and optional `OTEL_EXPORTER_OTLP_ENDPOINT` variables. Set the model in Settings. Finder launches do not inherit terminal exports, but opening this repository loads its `.env.local` model and telemetry settings.

Web search and page reading are off by default in the desktop app. Turn on
**Enable web search** in Settings, then enter a Firecrawl API key if Cloud
rejects keyless access, or enter the URL of a self-hosted Firecrawl server.
Saving tests search before enabling the tools. The server URL and enabled
preference persist across restarts; the API key stays in memory and must be
entered again after quitting. `FIRECRAWL_API_KEY` and `FIRECRAWL_API_URL` in
the launching environment are also supported. The opened project's `.env.local`
can supply `FIRECRAWL_API_KEY`; an inherited or Settings key takes precedence.
SearXNG and Wikipedia remain
selectable search alternatives. Finder launches do not inherit terminal exports.

Instrumentation remains in the shared Agni exporter, using the existing `@grafana/agento11y-core` payload types. It exports generations, workflow steps, traces, and metrics, with response IDs, model IDs, token usage, and agent version. Desktop sessions retain a stable conversation ID across turns. Exporting is initialized only when configured, and flushed when quitting. Tests verify payloads against a local receiver; a live Grafana stack has not been verified here. This repository's harness uses its existing OpenAI-compatible transport, not Vercel's AI SDK.

Data lives in `~/Library/Application Support/ai.coreagent.desktop/`: `sessions.json` holds task transcripts and `runtime.log` holds service diagnostics. Model tokens are never written there.

## Build from source

Prerequisites: repository dependencies, Node 22+, Rust stable, Xcode command-line tools, and Go (only to build px0).

```sh
npm ci
npm run build -w @core-agent/harness
npm run prepare:px0
npm run desktop:build
```

`prepare:px0` builds upstream px0 pinned to `02db0c7bac764192c0e5cd55e4cbfc7db1a38ac0` into `.build/core-agent-desktop/px0`. Alternatively supply `PX0_BINARY=/absolute/path/to/px0` when building. File search is bundled from the desktop package's `@vscode/ripgrep` dependency (a standalone ripgrep binary distributor). `npm run dev` rebuilds the frontend and service, then runs the Tauri development app.

The pinned px0 build applies [px0-embedded.patch](./px0-embedded.patch) to its web startup code. If supplying your own `PX0_BINARY`, build it with that patch to get the compact pane layout.

## Validate

```sh
npm run build
npm run typecheck
PX0_BINARY="$PWD/.build/core-agent-desktop/px0" npm test
npm --prefix harness run typecheck
npm --prefix harness run build
PX0_BINARY="$PWD/.build/core-agent-desktop/px0" npm --prefix harness test
npm --prefix harness run benchmark
```

The desktop test exercises the real shared loop, tool results, context restoration, cancellation, API authentication, and the real px0 embedding proxy. Standalone tests cover streaming and Grafana exports. On the development machine, 25 standalone startup samples measured ~21 ms median harness readiness and ~33 ms total process time; these are CLI measurements, not desktop-window paint times.

px0's upstream frame prohibition is adapted only in the app-owned loopback proxy. Its pane runs on a different origin with an unguessable URL prefix and no native IPC privileges. The separate chat API requires a per-launch token. px0 runs with its own agent, language servers, telemetry, and update checks disabled. Agents work directly in the chosen folder; this first version does not create worktrees or sandbox shell commands.
