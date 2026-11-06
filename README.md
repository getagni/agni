# Agni

A standalone coding-agent harness and desktop app. The desktop uses Tauri, a local Node service, and px0 for file browsing and diff review.

- `harness`: model transport, agent loop, native tools, workspace instructions and skills, cancellation, context compaction, and Grafana exports. Exposes the `@core-agent/harness` library and `agni` CLI (`core-agent` remains available as an alias).
- `desktop`: chat UI, saved tasks, interactive questions, GPT-4o titles, and the native desktop shell.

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

`npm run desktop:build` produces the native application. On macOS it is written to `desktop/src-tauri/target/release/bundle/macos/Agni.app`.

Configure the model endpoint and token in desktop Settings, or export `CUSTOM_LLM_URL` and `CUSTOM_LLM_TOKEN` before launching the CLI. The default model is `z-ai/glm-5.3`, with Wafer preferred and provider fallbacks enabled. See [.env.example](.env.example) for optional Grafana configuration; secrets must stay in ignored environment files.

```sh
node harness/dist/cli.js --cwd /path/to/project --prompt 'Explain the request lifecycle'
```

The harness builds from its own source and declared dependencies. It does not import editor sources, editor services, Electron, or an extension host. The old editor implementation is retained in Git history only.

See the [harness guide](harness/README.md) and [desktop guide](desktop/README.md) for API, configuration, and runtime details.

## License

Copyright (C) 2026 Agni. This project is licensed under the GNU Affero General Public License v3.0 — see [LICENSE.txt](LICENSE.txt).
