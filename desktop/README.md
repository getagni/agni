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

Agni starts in Read Only. Use **Trust this project** in Settings to load its `.env.local`, follow its repository instructions, and allow Agent mode. Trust is saved per project. A model URL and key travel together from one configuration source. Settings take precedence for the session, followed by a complete launching-environment profile, then a complete profile from a trusted project. Use HTTPS for remote models or HTTP on a loopback address for local development.

The desktop bundle targets Apple Silicon and includes Node and px0. Install the development tools your project uses, such as Git, compilers, or package managers. Local builds are for development. Use the signed release artifact when it is available.

The desktop checks GitHub Releases for the latest stable version at startup if
24 hours have passed since its last successful check, then repeats every 24
hours while the app stays open. If a newer version exists, a dismissible notice
appears at the bottom left and can open the release page in the browser.
The preview uses download-only updates. Open the release page to get a new build.

## Rehearse a desktop release

Run **macOS release rehearsal** from GitHub Actions. An unsigned run produces a
ZIP of the Apple Silicon app and exercises the packaged runtime with local mocks.
The workflow includes a source archive, inventory, CycloneDX SBOM, and checksums.
To attach release candidates, create a draft at the matching `vX.Y.Z` tag and
run with Apple signing and draft upload selected. The workflow uploads the
tested files to the draft. Publish the draft after testing the downloaded app
on a clean Mac account.

The signed path uses `APPLE_CERTIFICATE`, `APPLE_CERTIFICATE_PASSWORD`,
`APPLE_SIGNING_IDENTITY`, `APPLE_ID`, `APPLE_PASSWORD`, and `APPLE_TEAM_ID`
from GitHub Actions secrets, with Gatekeeper and notarization checks after
building. See [Tauri’s signing guide](https://v2.tauri.app/distribute/sign/macos/).

## Environment configuration and Grafana

To inherit model credentials or Grafana configuration already exported in a terminal, run the executable directly:

```sh
CORE_AGENT_WORKSPACE="$PWD" \
  "desktop/src-tauri/target/release/bundle/macos/Agni.app/Contents/MacOS/core-agent-desktop"
```

Set `AGNI_LLM_URL` to the provider’s full Chat Completions URL and `AGNI_LLM_KEY` to a key from that provider. See the [OpenRouter example](../README.md#cli). `AGNI_LLM_MODEL` sets the initial model for a new configuration. Finder launches use Settings or the trusted project’s configuration.

For Grafana, provide `AGENTO11Y_ENDPOINT`, `AGENTO11Y_AUTH_TOKEN`, and `AGENTO11Y_AUTH_TENANT_ID` together, with optional `OTEL_EXPORTER_OTLP_ENDPOINT` settings. To opt into Jev shell review, set the separate OpenRouter key `AGNI_JEV_API_KEY` in the launching environment. OpenRouter receives commands, workspace paths, and excerpts of task text. The optional [account service](../web/README.md) requires an explicit `AGNI_ACCOUNT_ORIGIN`.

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

## What leaves your Mac

- Your model provider receives messages, relevant conversation history, tool results, and any file content the harness reads for the task. The desktop also sends a short title request and sends attached images to the vision model when used.
- With web search enabled, the selected search service receives queries or page URLs. Jev shell review and hosted sign-in each require separate configuration. Desktop release checks contact GitHub.
- Optional Grafana exports contain IDs, model metadata, durations, and usage by default. Set `AGENTO11Y_CAPTURE_CONTENT=1` to include prompts, replies, tool inputs, and tool results. The generation, workflow, trace, and metric exports are tested against a local receiver.

The desktop stores transcripts and attachments in `sessions.json` under `~/Library/Application Support/ai.coreagent.desktop/`. `runtime.log` contains local service diagnostics. **Clear saved tasks and logs** in Settings clears those files’ contents. Model keys last for the session by default. Choose **Remember this key in macOS Keychain** to save the exact endpoint and key together. **Clear model key** removes the active and remembered keys. Launch variables remain a deliberate way to configure the next session. Share relevant diagnostic excerpts only after removing keys, prompts, and private paths.

## Try your first edit

Open a disposable Git project and ask a Read Only question about one file.
Then use **Trust this project** in Settings, choose **Agent**, and ask for a
small change to that file. Review the change in the px0 Git diff pane. Use your
editor’s undo or restore the sample file from Git when you’re finished. Agent
mode asks for confirmation before a turn in a Git project with local changes.

Press Option and Up or Down on a focused project in the sidebar to reorder it.
The status line announces connection, approval, and task state changes.

## Build from source

Builds require Node 22.15.0 or later, npm 11, Rust stable, and the Xcode command-line tools. Install Go to build px0 from source.

```sh
npm ci
npm run build -w @core-agent/harness
npm run prepare:px0
npm run desktop:build
```

`npm run desktop:build` creates `Agni.app` without updater signing credentials.
For local updater testing, set both `TAURI_SIGNING_PRIVATE_KEY` and
`TAURI_SIGNING_PRIVATE_KEY_PASSWORD` to also generate signed updater artifacts.
Set the password variable to an empty string for a passwordless key.

`prepare:px0` builds upstream px0 pinned to `02db0c7bac764192c0e5cd55e4cbfc7db1a38ac0` into `.build/core-agent-desktop/px0`. Alternatively supply `PX0_BINARY=/absolute/path/to/px0` when building. File search is bundled from the desktop package's `@vscode/ripgrep` dependency (a standalone ripgrep binary distributor). `npm run dev` rebuilds the frontend and service, then runs the Tauri development app.

If `npm ci` fails while looking up the ripgrep release, run
`node desktop/scripts/cache-ripgrep.mjs` before retrying. It downloads and
verifies the pinned Apple Silicon archive.

The pinned px0 build applies [px0-embedded.patch](./px0-embedded.patch) to its web startup code. If supplying your own `PX0_BINARY`, build it with that patch to get the compact pane layout.

## Rebuild a macOS release

Start from `agni-source.tar.gz` on the same GitHub release as the app, or check out the commit recorded in its `release-inventory.json`. Use Apple Silicon macOS with Xcode command-line tools, Node `24.23.0`, and the Rust and Go toolchain versions recorded in that inventory. The npm and Cargo lockfiles select the dependency versions.

```sh
npm ci
npm run prepare:px0
npm run build -w @core-agent/harness
npm run build -w core-agent-desktop
node desktop/scripts/release-inventory.mjs
npm exec -w core-agent-desktop -- tauri build --bundles app -- --locked
```

When working from an extracted source archive, set `AGNI_SOURCE_COMMIT` to the `agni.commit` value in the release inventory before running the inventory command. The command builds the app without updater signing credentials. Apple Developer ID signing and notarization require the release team's credentials.

`prepare:px0` checks out [the pinned px0 revision](https://github.com/px0-ai/px0/tree/02db0c7bac764192c0e5cd55e4cbfc7db1a38ac0), applies [Agni’s patch](px0-embedded.patch), builds the embedded web UI, and compiles the Go executable. The inventory records the Go module checksums and the patch hash. The ripgrep binary comes from [Microsoft’s v15.0.1 archive](https://github.com/microsoft/ripgrep-prebuilt/releases/tag/v15.0.1) through `@vscode/ripgrep@1.17.1`. It reports ripgrep `15.0.0`, revision `3a612f88b8`, with PCRE2 `10.45`. Node’s own component versions come from the bundled runtime. px0 fetches Mermaid `12.0.0` on demand.

The release inventory links to the locked npm and Rust dependency archives and the Go module sources. The app includes this inventory and its notices under `Agni.app/Contents/Resources/resources/`. The release workflow makes the exact Agni source, build scripts, lockfiles, and px0 patch available alongside the binaries. When distributing the standalone CLI, attach the source archive from its own build commit alongside its tarball. If the hosted web or Functions components ship, review the running version’s source link before deployment. See [AGPLv3 sections 6 and 13](https://www.gnu.org/licenses/agpl-3.0.en.html#section6).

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
