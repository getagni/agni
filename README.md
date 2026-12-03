# Agni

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

## Contributing and support

Looking for a first contribution? Browse the [open issues](https://github.com/getagni/agni/issues?q=is%3Aissue+is%3Aopen)
for a bug, feature, or documentation improvement you’d like to work on.
If you have an approach in mind, share it on the issue so others can follow along.

[CONTRIBUTING.md](CONTRIBUTING.md) covers build commands and local checks.
Use [GitHub Issues](https://github.com/getagni/agni/issues) for help, bug reports,
or ideas, and [SECURITY.md](SECURITY.md) for private vulnerability reports. See
the [changelog](CHANGELOG.md) for release notes.

## License

Agni started as a VS Code fork. The repository retains that history, and the
original VS Code source is present only in past commits. The source code for
the current Agni project was written for Agni.

Copyright (C) 2026 Agni. Agni releases its source code under the GNU Affero
General Public License v3.0 only (`AGPL-3.0-only`). See [LICENSE.txt](LICENSE.txt).
Third-party dependencies retain their own licenses.
