# Agni for px0

A standalone Node CLI and library built from the AgniHarness loop.
px0 handles code navigation and review; Agni handles model requests and tools.
No VS Code window, extension host, Electron, native addon, or background indexer starts.
All runtime source and host contracts live in this package; no editor checkout is needed.

## Build and run

From this repository, with its development dependencies installed:

```sh
npm ci
npm run typecheck --prefix harness
npm run build --prefix harness
node harness/dist/cli.js --help
```

Set `CUSTOM_LLM_URL` to the complete Chat Completions endpoint and
`CUSTOM_LLM_TOKEN` to its token, as with the existing harness. The default model,
GLM provider preferences, and reasoning settings are retained. Override the model
with `--model`. Credentials come from the process environment; the CLI does not
search for or load `.env` files.

```sh
node harness/dist/cli.js --cwd /path/to/repo --prompt 'Explain the request lifecycle'
```

Node 22 or newer and `rg` on PATH are required. The generated `dist/` directory is
self-contained; copy the whole directory to run it without this repository or
`node_modules`. Keep all generated chunks together.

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
