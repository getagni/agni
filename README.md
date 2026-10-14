# Core Agent

A standalone coding-agent harness and desktop app. The desktop uses Tauri, a local Node service, and px0 for file browsing and diff review.

- `packages/core-agent`: model transport, agent loop, native tools, workspace instructions and skills, cancellation, context compaction, and Grafana exports. Exposes the `@core-agent/harness` library and `core-agent` CLI.
- `packages/core-agent-desktop`: chat UI, saved tasks, interactive questions, GPT-4o titles, and the native desktop shell.

## Development

Requires Node 22+, npm, and ripgrep for CLI file searches. Desktop builds also require Rust and platform build tools; Go is needed only when building px0.

```sh
npm ci
npm run prepare:px0
npm run build
npm run typecheck
npm test
npm run dev
```

`npm run desktop:build` produces the native application. On macOS it is written to `packages/core-agent-desktop/src-tauri/target/release/bundle/macos/Core Agent.app`.

Configure the model endpoint and token in desktop Settings, or export `CUSTOM_LLM_URL` and `CUSTOM_LLM_TOKEN` before launching the CLI. The default model remains `z-ai/glm-5.2`. See [.env.example](.env.example) for optional Grafana configuration; secrets must stay in ignored environment files.

```sh
node packages/core-agent/dist/cli.js --cwd /path/to/project --prompt 'Explain the request lifecycle'
```

The harness builds from its own source and declared dependencies. It does not import editor sources, editor services, Electron, or an extension host. The legacy editor tree is no longer used by the standalone build; its removal is a separate pending cleanup.

See the [harness guide](packages/core-agent/README.md) and [desktop guide](packages/core-agent-desktop/README.md) for API, configuration, and runtime details.
