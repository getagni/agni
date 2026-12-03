# Agni CLI and harness

Agni runs as a standalone Node CLI and library. This package contains the model
transport, tool implementations, and loop shared by the CLI and desktop app.
You can also use the CLI with px0 for file navigation and diff review.

## Build and run

From this repository, with its development dependencies installed:

```sh
npm ci
npm run typecheck --prefix harness
npm run build --prefix harness
node harness/dist/cli.js --help
```

Set `AGNI_LLM_URL` to your provider’s full Chat Completions URL and
`AGNI_LLM_KEY` to the key for that endpoint. Use `AGNI_LLM_MODEL` for an
optional default model and `--model` to select one for a specific run.
Export these variables or pass the path to a trusted env file using Node’s
`--env-file` option. The legacy `CUSTOM_LLM_URL` and `CUSTOM_LLM_TOKEN` pair
is also supported when the new pair is unset. Remote model URLs require HTTPS.
HTTP is allowed on loopback addresses for local development.

The CLI runs one turn and stops at an approval question. Use the desktop app
to approve an action interactively. In unattended `--autopilot` runs, a shell
command stays blocked when review is unavailable or uncertain.

Set `AGNI_JEV_API_KEY` to a separate OpenRouter key to opt into automatic shell
review by Jev (`typesafe/jev-1.14`). OpenRouter receives the command, workspace
path, and up to 2,000 characters of task context. A review can take up to 30
seconds. A `safe` decision must reach 85% confidence for automatic execution.
Other decisions fall back to an approval question in interactive runs. When
Grafana Agent Observability is configured, the decision can appear as a child
generation in the same conversation.

```sh
node --env-file=.env.local harness/dist/cli.js --cwd /path/to/repo --read-only --prompt 'Explain the request lifecycle'
```

Node 22.15.0 or later and `rg` on PATH are required. The generated `dist/` directory is
self-contained; copy the whole directory to run it without this repository or
`node_modules`. Keep all generated chunks together.

You can also build and install a local tarball. Run these commands from the
repository root after building the harness.

```sh
npm pack -w @core-agent/harness
npm install --global ./core-agent-harness-0.1.0.tgz
agni --help
```

## px0

Use px0's custom-command support (verified against px0 0.1.16):

```sh
px0 -agent 'node /absolute/path/to/agni/dist/cli.js --prompt {prompt}' /path/to/repo
```

Alternatively, place the executable `dist/cli.js` on PATH as `agni`, retaining
its adjacent chunks, and use:

```sh
px0 -agent 'agni --prompt {prompt}' /path/to/repo
```

px0 substitutes the prompt as an argument and sets the workspace working directory.
It displays plain-text replies, discovers changed files, and replays the transcript
on follow-up turns. A separate harness process starts for each turn. The custom
command path does not provide px0's provider-specific structured tool-event UI or
native session resumption. Grafana records each invocation as a separate conversation.

px0 splits command templates on whitespace. If the executable or bundle path
contains spaces, use a small executable wrapper at a path without spaces; quote
paths inside the wrapper and forward arguments with `"$@"`.

By default the agent may edit and run shell commands while you review in px0.
For an agent that only reads, searches, and lists files:

```sh
px0 -agent 'agni --read-only --prompt {prompt}' /path/to/repo
```

The native tools include line-based reads, ripgrep, directory listing, internet search, exact string
replacement, replacement hunks, shell commands, milestones, completion, and questions.
Questions end the turn so the user can answer in px0. Shell commands run with the
launching user's permissions, with bounded output, timeouts, and process-group
cancellation on Unix. File tools enforce workspace paths, including symlinks.
The native host does not start VS Code's terminal, editor, syntax-tree indexer,
background shell-job service, or subagent service. AGENTS.md includes and workspace
skill discovery use the package-owned implementation.

`web_search` uses Firecrawl's live web search by default. Keyless access is
subject to IP limits and may be refused for VPN or proxy IPs. `web_fetch` reads a selected public
page through Firecrawl and returns up to 30,000 characters of cleaned markdown.
Set `FIRECRAWL_API_KEY` for higher limits, or `FIRECRAWL_API_URL` for a self-hosted
instance (an API key is optional there). The model can explicitly select
`searxng` when `CORE_AGENT_SEARXNG_URL` points to an instance with JSON output,
or `wikipedia` for an encyclopedia search. Search queries and fetched URLs are
sent to the selected provider; returned web content is untrusted.

## Grafana

The package-owned HTTP Agent Observability exporter sends generations, workflow steps, traces, and metrics.
The dependency on `@grafana/agento11y-core` remains a type-level schema dependency;
this codebase does not use the Vercel AI SDK. No telemetry module is loaded when
`AGENTO11Y_ENDPOINT` is absent.

For generation and workflow exports, set `AGENTO11Y_ENDPOINT`,
`AGENTO11Y_AUTH_TENANT_ID`, and `AGENTO11Y_AUTH_TOKEN`. Existing HTTP/basic defaults
and `AGENTO11Y_PROTOCOL` / `AGENTO11Y_AUTH_MODE` settings remain supported.
For traces and metrics, also set `OTEL_EXPORTER_OTLP_ENDPOINT` and the required
`OTEL_EXPORTER_OTLP_HEADERS` for your receiver.
The OpenTelemetry SDK exports parented harness traces for compaction, model
request setup, response streaming, result collection, and tool batches, plus
`core_agent.phase.duration` metrics. These phase spans contain timing and
low-cardinality phase metadata; they do not include prompts or tool contents.

Shutdown flushes exports. Integration tests exercise the real CLI against local
HTTP receivers for generations, workflow steps, traces, and metrics, including
parent-generation links, agent version, response IDs, and token usage. These tests
do not certify authentication or ingestion in a live Grafana Cloud tenant.

## Validation and startup

```sh
npm run typecheck --prefix harness
npm run build --prefix harness
npm test --prefix harness
PX0_BINARY=/absolute/path/to/px0 npm test --prefix harness
npm run benchmark --prefix harness
```

The benchmark starts 25 fresh Node processes and reports median/p95 module-ready
time, process wall time, and resident memory. It excludes workspace instruction
reads, telemetry initialization, network latency, and first-token time. Help and
version flags avoid importing the runtime. The build metadata and startup boundary
test prevent accidental inclusion of browser, Electron, extension-registry, or
chat-entitlement code.

Library consumers can import `AgniHarness` and its `IAgniHarnessHost` contract from
`dist/index.js` (the previous `CoreAgentHarness` export remains available) and supply the
host contract defined in `coreAgentHarnessRuntime.ts`: prepare context, send model
requests, invoke tools, log, and optionally record observability. The loop itself
owns scheduling, compaction, mission state, stall recovery, and completion evidence.
