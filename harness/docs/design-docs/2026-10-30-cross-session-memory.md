<!-- Copyright (c) 2026 Agni. Licensed under the GNU Affero General Public License v3.0. -->

# Cross-Session Memory for the Core Agent Harness

- **Status:** Proposed
- **Date:** 2026-10-30
- **Owners:** core-agent harness
- **Scope:** `harness/` (public API consumed by `desktop/` and `cli.ts`)

## 1. Problem

The harness keeps working memory only: a flat `transcript` (`harness/src/session.ts:61`) that is appended per turn, compacted at ~90% of the input window (`coreAgentHarnessRuntime.ts:201`), and persisted whole per session. Facts that would save the next session time — build commands that worked, a user's preference for `npm test` over ad-hoc scripts, a debugging dead end — live in the previous transcript and die with it. Compaction summaries are also session-local; they are never lifted out.

## 2. Goals / Non-goals

**Goals**

1. Carry durable facts across sessions without polluting every prompt.
2. Keep memory inspectable: plain markdown on local disk, never a vector DB.
3. Respect existing budgets: memory must fit inside the compaction target (`CORE_AGENT_COMPACTION_TARGET_TOKENS = 32_000`), not fight it.
4. Secret-safe by default: redact secrets before writing, never write credentials or keychain contents.
5. Observable: every read/write is a span + agento11y generation with tags.

**Non-goals**

1. Cloud-synced memory, team-shared memory, cross-machine sync.
2. Semantic/embedding retrieval over memory (may add later; not the default).
3. Memory-driven scheduling or autonomous behavior change.
4. `desktop/` UI for browsing/editing memories (logs only for v1).

## 3. Prior art (2026 landscape)

Both Claude Code and Codex CLI converged on: markdown-on-disk, an LLM write path, a bounded index, and a background consolidation pass.

| Component | Claude Code | Codex CLI | This design |
|---|---|---|---|
| Human-authored | `CLAUDE.md` (user/project/enterprise scopes) | `AGENTS.md` (32 KiB cap) | existing `AGENTS.md` + skills (`coreAgentWorkspaceDiscoveryCache.ts:17`) |
| Agent-authored | `memory/MEMORY.md` + topic files | `MEMORY.md`, `memory_summary.md`, `raw_memories.md` | `MEMORY.md` index + `topics/*.md` |
| Always-loaded budget | first 200 lines of index | ~5k tokens of summary | 1.5k-token index budget (see §5) |
| Write path | in-session, agent-initiated | async post-session pipeline (SQLite state) | hybrid: in-session **capture** + startup **extraction** |
| Consolidation | "Auto Dream" idle subagent | Phase 2 diff-gated subagent + global lock | startup, git-baseline diff-gated consolidation task |
| Pruning | 200-line cap + prune | usage ranking, `max_unused_days` | usage counters + `maxUnusedDays` |

Sources: [Claude Code memory docs](https://code.claude.com/docs/en/memory), [codex `codex-rs/memories/README.md`](https://github.com/openai/codex/blob/main/codex-rs/memories/README.md) (Phase 1 per-rollout extraction with DB job leases/concurrency caps/secret redaction; Phase 2 global lock + git-baseline + usage-ranked selection + `phase2_workspace_diff.md`).

## 4. Design

### 4.1 Store layout

Memory lives per project, next to the transcript store, never inside the workspace:

```
~/.core-agent/projects/<project-slug>/
  memory/
    MEMORY.md        # index: one pointer per memory, bounded by CORE_AGENT_MEMORY_INDEX_TOKENS
    topics/*.md      # detail files, read on demand
    .state.json      # job bookkeeping: lastExtractionAt, usage counters, watermarks
```

`<project-slug>` mirrors the existing session resource scheme (`Resource.from({ scheme: 'core-agent', path: \`/${this.id}\` })`, `session.ts:102`), so memory follows sessions rather than git repos. Env override: `CORE_AGENT_MEMORY_ROOT`.

### 4.2 Data model

```ts
export interface ICoreAgentMemoryIndexEntry {
	readonly id: string;            // stable slug, e.g. 'build-commands'
	readonly title: string;         // one line for the index
	readonly topicFile: string;     // 'topics/build-commands.md'
	readonly lastUsedAt?: number;   // epoch ms
	readonly usageCount: number;
	readonly updatedAt: number;
}

export interface ICoreAgentMemoryRecord {
	readonly id: string;
	readonly title: string;
	readonly content: string;
	readonly sourceSessionId: string;
	readonly createdAt: number;
	readonly confidence: 'observed' | 'user-stated';
}
```

Write rules: the markdown topic files **are** the store (`.state.json` is derived cache only). Records are append-only per topic file; consolidation rewrites them.

### 4.3 Read path

`matchingWorkspaceSkills` already scores skills against the request (`session.ts:179`). Do the same for memory:

1. At session start, load `MEMORY.md` (or `topics/` tree if no index yet).
2. Score each entry against the user message (keyword re-use of `coreAgentWorkspaceSkills.ts` scoring).
3. Inject top-k entries as a `## Recall` section via the prompt context (the way `context.agentsMdSection` flows today, `coreAgentAgentModePrompt.ts:31-39`), hard-capped at `CORE_AGENT_MEMORY_INJECT_MAX_TOKENS`.
4. On-demand: the agent may `read_file` any `topics/*.md` with the standard file tools (the memory root is reachable through the existing sandbox file service).
5. Reuse existing budget enforcement: injected memory counts against `estimateCoreAgentTokens`, and the agento11y span gets `core_agent.memory.injected_tokens`.

`MEMORY.md` itself is never treated as enforced configuration — memory is context, and the prompt already says the model must verify against the workspace (`session.ts:119`).

### 4.4 Write path — in-session capture (Phase A)

Small, prompt-directed, not a new tool:

1. Add a section to the agent-mode prompt: **"Memory instructions"** — when you learn a durable fact (build command that worked, test preference, convention the user corrected you on, debugging dead-end), write it to the memory root using the existing file tools, with a fixed template (`topics/<slug>.md`, frontmatter: `title`, `sourceSessionId`, `confidence`, `updatedAt`). No new tool IDs to register.
2. Capture runs **at compaction time** (piggyback, not a separate model call): when `compactCoreAgentMessages` (`coreAgentContextManager.ts:54`) fires and produces a summary, opportunistically persist that summary as a `memory/topics/<sessionId>.md` artifact keyed by the *compact* event, so summaries are not lost. Summaries already preserve "concrete decisions, constraints, user intent" (`coreAgentHarnessRuntime.ts:211`).
3. Secret redaction: before any write to the memory root, scrub tokens matching known credential shapes (env `*_TOKEN`, `*_KEY`, `*_SECRET` patterns, AWS keys, bearer strings). Follow the same deny-by-default conventions the harness applies to `.env.example` and sandboxed env handling; add a small `redactMemorySecrets` helper in `harness/src/harness/coreAgentMemoryStore.ts`.
4. Dedup guard: before appending, grep the topic file for a similar title/content hash; if the file already starts with the same note (same first 200 chars), skip the write and increment `usageCount`.

### 4.5 Write path — post-session extraction (Phase B)

Codex-style async pipeline, but riding the existing harness primitives instead of a new state DB:

1. **Trigger.** At `NativeAgentSession.run` start (`session.ts:82`), before the first model call, if `CORE_AGENT_MEMORY_ROOT` exists and `.state.json: lastExtractionAt` is older than `CORE_AGENT_MEMORY_EXTRACTION_MIN_AGE_MS` (default 1h), kick off a fire-and-forget async task (never blocking the user request).
2. **Eligibility.** Select recent persisted session transcripts within an age window; skip ephemeral sessions and sub-agent sessions (same rules as codex: interactive sources only, not already claimed). Claim via a lock file `memory/.extraction.lock` (pid + timestamp, stale after 10m).
3. **Extract.** One summarization model call per transcript, with the same style of system prompt as the compaction summarizer ("preserve concrete decisions, constraints, user intent, build commands, unresolved questions"), asking for structured markdown out. Concurrency-capped at 2, retries with backoff once; failures never surface to the user's run.
4. **Redact.** `redactMemorySecrets` on the model output before it ever touches disk.
5. **Store.** Append as `memory/topics/<sessionId>.md`, and add/update `MEMORY.md` index entry via `apply_patch`-equivalent code path (`replace_string_in_file` semantics, atomic tmp+rename), never new tool calls at runtime.
6. **Usage bookkeeping.** When the read path injects a memory into the prompt, bump `usageCount`/`lastUsedAt` in `.state.json` (cheap, no model call).

### 4.6 Consolidation (Phase C)

At startup (same trigger as extraction, after it), run consolidation only when the memory tree is dirty:

1. `memory/` is a **git-baseline directory** (init `memory/.git` on first use, like codex). Compute `git status --porcelain`; if clean, done — no model call, no cost.
2. If dirty, run one bounded consolidation turn (a subagent via the existing `run_subagent` path, `CORE_AGENT_MAX_SUBAGENT_TURNS = 16`): input = `phase2_workspace_diff.md` (generated diff), output = rewritten `MEMORY.md` + merged/deduped `topics/*.md`.
3. Cap: consolidation output must keep `MEMORY.md` index under `CORE_AGENT_MEMORY_INDEX_TOKENS` (default 1.5k tokens) and prune topics not referenced by the index. Delete-by-age only via `maxUnusedDays` (default 90); **deletion requires the diff shown to the user** in the log/status event, and v1 does not `rm` anything from the repo workspace — only from the memory root, which is outside the repo.
4. After success, `git add -A && git commit` on the baseline so the next run diff-starts from the new baseline. Never push, never share.

### 4.7 Cancellation, locking, failure modes

- All memory work is fire-and-forget and cancellable with the session's `CancellationToken`; never blocks `run()`, never throws into the user turn.
- Locks: `.extraction.lock`, `.consolidation.lock` with pid+timestamp; stolen after 10m staleness; single-flight per memory root (global lock semantics like codex's Phase 2).
- Compaction keeps priority over memory extraction: if the context is under 90% budget, extraction yields the provider budget (it's a background task; it can wait or be dropped).
- observability: `startCoreAgentSpan('core_agent.memory.extract' | '.consolidate' | '.inject')`, generation tags `call_type: 'memory_extraction' | 'memory_consolidation'` (mirrors `session.ts:108`).

### 4.8 Security & privacy

- Memory stays local; no network calls beyond the configured model endpoint (memory extraction uses the same `sendChatRequest` path as everything else).
- Secrets redacted before write (§4.4.3); **memory file writes are restricted to the memory root** — apply_patch/replace_string to memory paths must go through the same sandbox file service checks as workspace files.
- Prompt-injection: memory content is **untrusted context**. The recall section is labeled (`## Recall (from prior sessions; verify against the workspace)`), and the prompt already treats attached/derived content as untrusted (`session.ts:96`, `session.ts:119`).
- AGENTS.md must stay human-authored: consolidation may **update** `MEMORY.md`/topics under the memory root only — never `AGENTS.md`, never `skills/`.

### 4.9 Configuration

```ts
// coreAgentConstants.ts additions
export const CORE_AGENT_MEMORY_CONFIG_KEY = 'chat.coreAgent.memory';
export const CORE_AGENT_MEMORY_INDEX_TOKENS = 1_500;        // recall budget
export const CORE_AGENT_MEMORY_INJECT_MAX_TOKENS = 800;    // per-turn injection cap
export const CORE_AGENT_MEMORY_EXTRACTION_MIN_AGE_MS = 60 * 60 * 1000;
export const CORE_AGENT_MEMORY_MAX_UNUSED_DAYS = 90;
export const CORE_AGENT_MEMORY_EXTRACT_CONCURRENCY = 2;
export const CORE_AGENT_MEMORY_TOP_K = 5;
```

Default on or off? Ship **off by default** (`CORE_AGENT_MEMORY_CONFIG_KEY` default disabled) until extraction quality is validated, mirroring codex's `[features] memories = true` opt-in. `.env.example` gets `CORE_AGENT_MEMORY_ROOT=` documented.

## 5. Reference architecture diagram

```
            ┌────────────────────────────────────────────────────────────┐
            │ harness process (session)                                  │
            │                                                            │
            │  NativeAgentSession.run()                                  │
            │  ┌──────────────────────────────────────────────────────┐│
            │  │ 1. read MEMORY.md (budget-capped)                    ││
            │  │ 2. score vs prompt → top-k → '## Recall' in sysprompt  ││
            │  │ 3. background: extraction (1h window) → topics/*.md   ││
            │  │ 4. background: consolidation if git-baseline dirty      ││
            │  │ 5. bump usageCount on injection                         ││
            │  └──────────────────────────────────────────────────────┘│
            │            │ writes/reads (redacted, sandbox-checked)     │
            └────────────▼─────────────────────────────────────────────┘
            ~/.core-agent/projects/<slug>/memory/
              MEMORY.md        ← index, ≤1.5k tokens, one line/pointer
              topics/*.md      ← detail, frontmatter, append-only
              .state.json      ← usage counters, watermarks, locks
              .git             ← consolidation baseline (never pushed)
```

## 6. Impact on existing code

| File | Change |
|---|---|
| `harness/src/coreAgentConstants.ts` | add memory constants (§4.9) |
| `harness/src/session.ts` | read path injection + startup task kickoff + usage bump |
| `harness/src/harness/prompts/...` | new `buildMemorySection` prompt section |
| new `harness/src/harness/coreAgentMemoryStore.ts` | store, index IO, redaction, locks, git baseline |
| new `harness/src/harness/coreAgentMemoryExtraction.ts` | Phase B pipeline |
| new `harness/src/harness/coreAgentMemoryConsolidation.ts` | Phase C subagent turn |
| `harness/test/unit/` | new `coreAgentMemory*.test.ts` |

## 7. Milestones / TODO

### M1 — Memory store + read path (foundational) ✅ start here
- [ ] `1.1` Add constants + config key (`coreAgentConstants.ts`) with feature flag default **off**
- [ ] `1.2` Create `coreAgentMemoryStore.ts`: resolve memory root (env override), load/save `MEMORY.md` + topics, atomic tmp+rename writes, `.state.json` helpers
- [ ] `1.3` `redactMemorySecrets()` helper + unit tests (env token patterns, AWS keys, bearer)
- [ ] `1.4` Index parser/renderer: `MEMORY.md` ↔ `ICoreAgentMemoryIndexEntry[]` round-trip tests
- [ ] `1.5` Scoring re-use: adapt `matchingWorkspaceSkills` scoring for memory entries, top-k selection, token budget cap
- [ ] `1.6` `buildMemorySection()` prompt section + `session.ts` read-path injection + agento11y span + `usageCount` bump on inject
- [ ] `1.7` Unit tests: injection stays under `CORE_AGENT_MEMORY_INJECT_MAX_TOKENS`; no memory → no prompt change

### M2 — In-session capture (prompt-directed writes)
- [ ] `2.1` Topic file template + frontmatter (`title`, `sourceSessionId`, `confidence`, `updatedAt`)
- [ ] `2.2` Sandbox-check memory-root writes (same file-service validation as workspace)
- [ ] `2.3` Dedup guard (first-200-chars hash + title match) before append
- [ ] `2.4` Prompt section: memory-writing instructions (durable facts only; never secrets; cite files)
- [ ] `2.5` Persist compaction summaries as `topics/<sessionId>-compact.md` artifacts (piggyback, `coreAgentHarnessRuntime.ts:201-230`)
- [ ] `2.6` Unit tests: capture template render + dedup skip; integration test with mock HTTP model

### M3 — Post-session extraction (async pipeline)
- [ ] `3.1` `.state.json` `lastExtractionAt` watermark + age-window eligibility check at `run()` start
- [ ] `3.2` `.extraction.lock` (pid+ts, stale 10m) + single-flight per root
- [ ] `3.3` Eligible-transcript selection from the existing persisted-session store
- [ ] `3.4` Per-transcript structured extraction call (concurrency 2, retry×1 backoff, cancellation-aware)
- [ ] `3.5` Redact → atomic write → index upsert; failures never throw into user turn
- [ ] `3.6` Integration test: mock HTTP server returns extraction payload; assert store + index + usage bookkeeping

### M4 — Consolidation (diff-gated)
- [ ] `4.1` `memory/.git` init + baseline commit helper (never push)
- [ ] `4.2` Dirty check via `git status --porcelain`; skip model call when clean
- [ ] `4.3` `phase2_workspace_diff.md` generation on dirty runs
- [ ] `4.4` Consolidation subagent turn (existing `run_subagent`, no network, local writes only, collab disabled)
- [ ] `4.5` Index cap enforcement (≤1.5k tokens), orphaned-topic prune, `maxUnusedDays` deletion with user-visible log
- [ ] `4.6` Baseline reset after success; watermark bookkeeping in `.state.json`
- [ ] `4.7` Tests: clean-tree short-circuit, cap enforcement, prune logic

### M5 — Ship readiness
- [ ] `5.1` Feature flag default decision + `AGENTS.md`/README docs for `CORE_AGENT_MEMORY_ROOT`
- [ ] `5.2` CLI surface (`cli.ts`): `--memory-status`, `--memory-consolidate` dry-run print
- [ ] `5.3` Desktop integration: recall section visible in the prompt trace, log-only v1
- [ ] `5.4` Agento11y dashboards: extraction/consolidation/injection spans + injected-token counts
- [ ] `5.5` Full harness regression: `npm run build` → `npm run typecheck` → `npm test` green; memory tests included in default `npm test`

## 8. Open questions

1. Should recall injection be per-turn re-scored (every model call) or once at session start? Once-at-start is cheaper; per-turn catches topic shifts mid-session.
2. `memory/topics/<sessionId>.md` per session vs. merged by topic — per-session favors traceability and pruning; topic-merge favors compactness. Proposal: per-session raw files, consolidated into topic files (matches codex).
3. Does the desktop want a memory browser/editor or is log-only fine for v1? Log-only for v1 per §2 non-goal 4.
4. Should extraction run on the CLI at all, or only desktop/interactive sessions? Codex restricts to interactive sources; propose same.
