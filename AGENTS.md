# Core Agent contributor instructions

This repository contains a standalone Node harness and Tauri desktop application.

- Keep the harness under `packages/core-agent` independent of desktop UI and editor code. Consumers use the `@core-agent/harness` public exports.
- Use TypeScript with strict types, tabs, and the existing Microsoft MIT attribution for derived code.
- Do not commit credentials, captured conversations, generated bundles, native build output, or local task state.
- After changes, run `npm run build`, then `npm run typecheck`. Fix compilation errors before running `npm test`.
- Tests use Node's built-in test runner. Unit tests live in `packages/core-agent/test/unit`; CLI and desktop integration tests use local mock HTTP servers.
- Use `PX0_BINARY` to opt into px0 integration tests. Building the desktop requires a pinned px0 binary from `npm run prepare:px0` or `PX0_BINARY`.
- Keep runtime cancellation, persisted conversations, question submission, and all Grafana export channels working when changing the harness.
