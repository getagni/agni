# Core Agent contributor instructions

This repository contains a standalone Node harness in `harness/` and a Tauri desktop application in `desktop/`.

- Keep the harness independent of the desktop UI. The desktop consumes the `@core-agent/harness` public exports; keep app-specific UI and native shell code in `desktop/`.
- Use TypeScript with strict types, tabs, and the existing Agni AGPL-3.0 attribution for derived code.
- Do not commit credentials, captured conversations, generated bundles, native build output, or local task state.
- After changes, run `npm run build`, then `npm run typecheck`. Fix compilation errors before running `npm test`.
- Tests use Node's built-in test runner. Unit tests live in `harness/test/unit`; CLI and desktop integration tests use local mock HTTP servers.
- Use `PX0_BINARY` to opt into px0 integration tests. Building the desktop requires a pinned px0 binary from `npm run prepare:px0` or `PX0_BINARY`.
- Keep runtime cancellation, persisted conversations, question submission, and all Grafana export channels working when changing the harness.
- Keep `gcx` installed and available on `PATH` outside the sandbox. Use that copy for Grafana Agent Observability work so it can access OS keychain credentials, the network, and the local OAuth callback; do not install or use a sandboxed copy.
