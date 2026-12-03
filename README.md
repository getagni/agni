<h1>
  <img alt="Agni" src=".github/assets/agni-logo.svg" width="288" height="87">
</h1>

Agni is a coding agent for the terminal and macOS. Use it to explore a codebase,
make a change, or study how a coding agent goes from a prompt to a patch.

The desktop puts the conversation next to a file tree and Git diff powered by
[px0](https://github.com/px0-ai/px0). The desktop and CLI share the same harness,
so the code you read here is the code that runs your tasks.

![Agni answering a question about a JavaScript project alongside the source file in light-mode px0](.github/assets/desktop-preview.png)

## Try Agni

### Desktop

Agni supports Apple Silicon Macs. Check [GitHub Releases](https://github.com/getagni/agni/releases)
for downloads, or [build from source](desktop/README.md#build-from-source).

1. Open a small project you’re comfortable experimenting in.
2. Select **Connect model**. Choose a provider or enter a custom endpoint, add
   a key from that provider and a model ID, then test the connection and save.
   The **OpenRouter** preset fills in the URL for you. Get your key from the
   [OpenRouter dashboard](https://openrouter.ai/settings/keys).
3. Choose **Read Only** and ask, “Where does this project start, and which files should I read first?”

### CLI

Use Node 22.15.0 or later and npm 11. Install `rg` on your `PATH` for file search.
The CLI builds from source with these tools.

```sh
git clone https://github.com/getagni/agni.git
cd agni
npm ci
npm run build -w @core-agent/harness
cp .env.example .env.local
```

Fill in `.env.local` with your provider’s settings. Agni sends requests to the
full OpenAI-compatible Chat Completions URL in `AGNI_LLM_URL`, including the
`/chat/completions` path. Set `AGNI_LLM_KEY` to an API key issued by the same
provider. Use HTTPS for remote endpoints. The file is ignored by Git.

For OpenRouter, replace `your-openrouter-key` with a key from the
[OpenRouter dashboard](https://openrouter.ai/settings/keys).

```dotenv
AGNI_LLM_URL=https://openrouter.ai/api/v1/chat/completions
AGNI_LLM_KEY=your-openrouter-key
AGNI_LLM_MODEL=z-ai/glm-5.3
```

`AGNI_LLM_MODEL` is optional. Use `--model` to pick a different model for one run.

```sh
node --env-file=.env.local harness/dist/cli.js \
  --cwd /path/to/project --read-only --prompt 'Explain this project'
```

You can also export the variables in your shell and run the same command without
`--env-file`. Models with function calling can use Agni’s tools. Your provider
controls billing, and one task can make several model requests.

See the [CLI guide](harness/README.md) and [desktop guide](desktop/README.md)
for configuration and feature details.

## Learn harness engineering

A harness is the code that assembles a request for the model, gives it tools,
and decides what happens when it asks to use one. Agni’s implementation is in
[`harness/src`](harness/src). Start with a single turn:

1. **Assemble context.** [`session.ts`](harness/src/session.ts) brings together
   conversation history, the workspace, instructions, and the selected mode.
   The [context manager](harness/src/harness/coreAgentContextManager.ts) compacts
   older tool results as the conversation grows.
2. **Read the model’s response.** [`model.ts`](harness/src/model.ts) translates
   messages to a Chat Completions request and parses the streamed response.
   Tool-call arguments can arrive in several chunks.
3. **Run the tools.** [`tools.ts`](harness/src/tools.ts) implements file search,
   reads, edits, and shell commands. The [tool scheduler](harness/src/harness/coreAgentToolScheduler.ts)
   can run independent reads together and sequences calls that mutate the workspace.
4. **Feed results back and decide when to stop.** The
   [shared loop](harness/src/harness/coreAgentHarnessRuntime.ts) returns tool
   results to the model. The [mission controller](harness/src/harness/coreAgentMissionController.ts)
   checks whether an edit has verification evidence before treating the task as complete.

![A prompt asking Agni to review a retry-policy change alongside the Git diff in light-mode px0](.github/assets/desktop-diff.png)

You can follow that loop without a provider account. The
[fragmented-stream integration test](harness/test/cli.test.mjs#L100) runs the CLI
against a local HTTP server. The mock model asks to read a file, the CLI runs the
tool, and the test checks the messages sent on the next model request. Run it
after building the harness:

```sh
node --test --test-name-pattern='fragmented SSE tool call' harness/test/cli.test.mjs
```

If you’re exploring a design question, open a [GitHub issue](https://github.com/getagni/agni/issues/new/choose)
with the behavior you’re tracing and the part of the code you’re looking at.

## SWE-bench Verified

In October 2026, an early Agni harness using GLM-5.2 resolved **351 of 500 tasks
(70.2%)** in Harbor 0.24.0, with one attempt per task. The maintainer-reported
API spend was **about $165** (about **$0.33 per task**).
[Harness revision](https://github.com/getagni/agni/tree/704ea904179d62ee457cf1b85c0773bfe6ca1547/harness) ·
[Harbor setup](benchmark/harbor/README.md)

SWE-bench Verified gives an agent a real GitHub issue and a checkout from before
the fix. The agent produces a patch, and tests check whether it fixes the issue
and preserves existing behavior. The benchmark covers 500 human-reviewed tasks.
[Benchmark methodology](https://openai.com/index/introducing-swe-bench-verified/)

In SWE-bench’s Bash Only run, **mini-SWE-agent 2.0.0 with Claude Opus 4.6**
resolved **75.6%** at **$275.76 for 500 tasks** (about **$0.55 per task**).
[Official leaderboard data](https://github.com/SWE-bench/swe-bench.github.io/blob/193160a463a435d05cf44a1fa9dc5eac832113c3/data/leaderboards.json)

In Vals AI’s September 2026 results, **mini-SWE-agent** reached **97.0% at $1.29
per task** with Claude Opus 5 and **96.4% at $0.10 per task** with DeepSeek V4 Pro
0813. **Claude Code with Opus 4.8** reached **85.8% at $0.67 per task**. These
runs used different combinations of models, harnesses, and settings.
[Vals AI results and methodology](https://www.vals.ai/benchmarks/swebench)

## Contributing and support

Looking for a first contribution? Browse the [open issues](https://github.com/getagni/agni/issues?q=is%3Aissue+is%3Aopen)
for a bug, feature, or documentation improvement you’d like to work on.
If you have an approach in mind, share it on the issue so others can follow along.

[CONTRIBUTING.md](CONTRIBUTING.md) covers build commands and local checks.
Use [GitHub Issues](https://github.com/getagni/agni/issues) for help, bug reports,
or ideas, and [SECURITY.md](SECURITY.md) for private vulnerability reports. See
the [changelog](CHANGELOG.md) for release notes.

## License

Agni started as a VS Code fork, but eventually all of that code was put away 
to start a new Tauri-based desktop app. The repository retains that history, 
and the original VS Code source is present only in past commits. 

The source code for the current Agni project was written entirely from scratch.

Copyright (C) 2026 Agni. Agni releases its source code under the GNU Affero
General Public License v3.0 only (`AGPL-3.0-only`). See [LICENSE.txt](LICENSE.txt).
Third-party dependencies retain their own licenses.
