# Contributing to Agni

For bugs and feature requests, use [GitHub Issues](https://github.com/getagni/agni/issues/new/choose). Send security reports through the private route in [SECURITY.md](SECURITY.md).

Use Node 22.15.0 or later with npm 11. Desktop builds also require Apple Silicon macOS, the Xcode command-line tools, Rust, and Go. Run these checks from the repository root before opening a pull request.

```sh
npm ci
npm run prepare:px0
npm run build
npm run typecheck
PX0_BINARY="$PWD/.build/core-agent-desktop/px0" npm test
```

For harness-only changes, run `npm run build -w @core-agent/harness`, `npm run typecheck -w @core-agent/harness`, and `npm test -w @core-agent/harness`. Harness tests use local HTTP mocks. Install ripgrep on `PATH` to use CLI file search.

Keep the harness independent of the desktop and use its public exports from desktop code. Include steps to verify your change. Use a disposable project and fake credentials for examples, screenshots, and logs. See [AGENTS.md](AGENTS.md) for repository conventions.
