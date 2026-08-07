# Launch Skill Feature Testing Pipeline Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the `.agents/skills/launch` pipeline reliable for automated Core Agent feature testing without GitHub/Copilot keychain auth — using `CUSTOM_LLM_*` environment variables instead.

**Architecture:** Core Agent is the **default** launch path in this repo — no special flags. `launch.sh` always creates a fresh throwaway profile, validates `CUSTOM_LLM_*`, forwards env into Electron, disables Copilot extensions, and injects `chat.coreAgent.enabled: true`. Legacy Copilot auth is opt-in via `--copilot-seed` (slim-copy from `~/.vscode-oss-dev`). A `core-agent-smoke.mts` runner wraps `launch.sh` + `@playwright/cli` + `monaco-paste.sh` for a one-command health check.

**Tech Stack:** Bash (`launch.sh`), Node/TypeScript smoke runner, `@playwright/cli`, Core Agent workbench path (`CUSTOM_LLM_URL` / `CUSTOM_LLM_TOKEN`).

---

## Problem Statement

| Symptom | Root cause |
|---------|------------|
| macOS keychain prompts / failures | Slim copy preserves `User/globalStorage/state.vscdb` SecretStorage blobs encrypted with OS keychain |
| "Sign in to GitHub" blocks automation | Copilot setup welcome views + missing `CUSTOM_LLM_*` env vars |
| Chat send does nothing | No LLM credentials; Core Agent model registered but HTTP calls fail without env vars |
| `--use-mock-keychain` in SKILL.md | Flag documented but never implemented |

## Answer: Do NOT add CUSTOM_LLM_* to keychain

`CUSTOM_LLM_URL` and `CUSTOM_LLM_TOKEN` are read from **process environment** (`readCustomLlmEnv()` in `coreAgentMode.ts`). Export them in your shell before launch:

```bash
export CUSTOM_LLM_URL='https://your-endpoint/v1/chat/completions'
export CUSTOM_LLM_TOKEN='your-token'
# optional:
export CUSTOM_LLM_DEBUG=1
```

For repeated local runs, source a gitignored `.env.local` (see Task 4).

---

## File Structure

```
.agents/skills/launch/
├── SKILL.md                              # Core Agent as default; --copilot-seed legacy
├── scripts/
│   ├── launch.sh                         # default = Core Agent; --copilot-seed opt-in
│   ├── launch.test.sh                    # fast + optional integration regression tests
│   ├── monaco-paste.sh                   # unchanged
│   └── core-agent-smoke.mts              # one-command feature-test health check
docs/
└── core-agent-v1.md                      # cross-link launch skill for automation
.env.local.example                        # template (gitignored actual .env.local)
```

---

## Phase 0 — launch.sh: Core Agent as default

### Task 0: Default launch = fresh profile + Core Agent

**Files:**
- Modify: `.agents/skills/launch/scripts/launch.sh`

- [x] **Step 1: Remove `--core-agent` / `CORE_AGENT` flag**

Default behavior IS Core Agent. No opt-in flag needed.

- [x] **Step 2: Fresh profile by default**

When no `--copilot-seed`, skip rsync — only `mkdir -p "$DEST_UDD/User"`.

- [x] **Step 3: Validate env on default path**

```bash
if [[ "$COPILOT_SEED" != "1" ]]; then
  if [[ -z "${CUSTOM_LLM_URL:-}" || -z "${CUSTOM_LLM_TOKEN:-}" ]]; then
    echo "[launch.sh] CUSTOM_LLM_URL and CUSTOM_LLM_TOKEN must be set..." >&2
    exit 2
  fi
fi
```

- [x] **Step 4: Disable Copilot extensions on default path**

- [x] **Step 5: Forward CUSTOM_LLM_* env vars explicitly**

- [x] **Step 6: Add `--copilot-seed` for legacy Copilot path**

Accept `--core-agent` / `--fresh-profile` as silent no-ops for backward compat.

---

### Task 1: Inject Core Agent settings into throwaway profile

**Files:**
- Modify: `.agents/skills/launch/scripts/launch.sh`

- [x] **Step 1: Always inject on default path**

```json
{
  "files.simpleDialog.enable": true,
  "chat.coreAgent.enabled": true
}
```

- [x] **Step 2: Manual smoke — launch without keychain prompt**

Verified via `npm run test:launch-skill:integration` (dummy `CUSTOM_LLM_*`, CDP JSON in ~3s).

Also fixed macOS IPC socket path limit: `RUN_DIR` now uses `/tmp/vsc-<stamp>` (short paths).

---

### Task 2: Remove stale `--use-mock-keychain` references

**Files:**
- Modify: `.agents/skills/launch/SKILL.md`

- [x] **Step 1: Delete `--use-mock-keychain` examples**

---

## Phase 1 — Feature test smoke runner

### Task 3: Create `core-agent-smoke.mts`

**Files:**
- Create: `.agents/skills/launch/scripts/core-agent-smoke.mts`

- [x] **Step 1: Implement runner** (calls `launch.sh` with no special flags)

- [ ] **Step 2: Run smoke with real credentials** (requires your `.env.local`)

```bash
set -a && source .env.local && set +a
npm run smoke:core-agent
```

---

### Task 4: Env template for local dev

**Files:**
- Create: `.env.local.example`
- Modify: `.gitignore`

- [x] **Step 1: Add example file**
- [x] **Step 2: Document sourcing in SKILL.md**

---

## Phase 2 — Documentation

### Task 5: Rewrite launch SKILL.md

- [x] **Step 1: Core Agent as default, `--copilot-seed` as legacy**
- [x] **Step 2: Cross-link in `docs/core-agent-v1.md`**

---

## Phase 3 — Optional hardening (follow-up)

- [x] Wire `core-agent-smoke.mts` into `npm run smoke:core-agent`
- [x] Add `npm run test:launch-skill` (+ `:integration` for CDP launch)
- [ ] CI job with `CUSTOM_LLM_*` secrets
- [x] Agents window smoke (`--agents` passthrough on launch.sh + core-agent-smoke.mts)
- [ ] Product-code: suppress Copilot welcome when `coreAgentModeEnabled`

---

## Verification Checklist

- [x] `launch.sh` exits 0 with valid `CUSTOM_LLM_*` set (no flags) — `test:launch-skill:integration`
- [x] `launch.sh` exits 2 with clear message when env vars missing — `test:launch-skill`
- [x] No macOS keychain prompt on default launch (fresh profile, no SecretStorage copy)
- [ ] Chat panel does not show "Sign in to GitHub" — requires manual/`smoke:core-agent` with real credentials
- [ ] `core-agent-smoke.mts` completes with `"ok": true` — requires real `CUSTOM_LLM_*` + LLM endpoint
- [ ] `--copilot-seed` still works for legacy Copilot testing — manual (needs authed seed profile)

---

## Execution Handoff

Plan saved to `docs/superpowers/plans/2026-08-07-launch-feature-testing-pipeline.md`.

**Status:** Phases 0–2 complete. Automated regression: `npm run test:launch-skill` (fast) / `test:launch-skill:integration` (spawns Code OSS). End-to-end chat smoke: `npm run smoke:core-agent` after sourcing `.env.local`. CI still follow-up.
