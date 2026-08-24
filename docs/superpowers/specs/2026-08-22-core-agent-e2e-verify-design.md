# Core Agent End-to-End Verification

**Date:** 2026-08-22  
**Status:** Approved for implementation on `core-agent-e2e-verify`  
**Scope:** AGENTS.md depth-1 includes, one ranked Verify prompt, harness completion kinds  
**Does not change:** Copilot Chat (`extensions/copilot/**`), product-surface catalogs in Core Agent prompts

## Problem

Core Agent already says “persist,” “verify the original symptom,” and “don’t trust typecheck for UI.” Those sentences compete with a louder “compile and run tests before saying done” rule, and `evaluateCompletion` treats typecheck as verification. The model can edit a nearby file, cite compile output, and stop without checking the running surface the user named.

Workspace `AGENTS.md` is injected, but this repo’s file is a pointer to another markdown file. Pointers are not followed, so architecture that lives behind the link never reaches the model.

## Decision

1. **Static system prompt stays product-agnostic.** No Chat panel, Agents window, Code OSS, or this-repo paths in Core Agent prompt sections or guards.
2. **Follow AGENTS.md links at depth 1** into the same dynamic prompt block, for any workspace.
3. **One ranked Verify bar** in the prompt. Compile/typecheck is never completion evidence.
4. **Harness enforces kinds:** `runtime` / `test` / `compile`. User-facing requests need `runtime`. Matching workspace skills must be read before `task_complete`.

## AGENTS.md includes

After loading each workspace-folder root `AGENTS.md`, extract hrefs from that file only (do not recurse into included bodies).

Extract from:

- Markdown links `[text](relative/file.md)`
- Backtick paths `` `relative/file.md` ``
- Referential phrases `see|read|follow|open|include` followed within 80 characters by a path ending in `.md`, `.markdown`, or `.txt`

Skip fenced code blocks, `http(s):` / other schemes, `command:`, absolute paths, and anything that resolves outside the workspace folder (`..` escape). Cap 8 unique hrefs, 32 KiB per file (truncate with a marker), 48 KiB total. Missing/failed reads are skipped; loading never fails the chat request.

Format under the folder heading:

```
## <folder>
<AGENTS.md body>

### Included from AGENTS.md: <relative path>
<body>
```

Discovery cache version includes included-file mtimes so a pointer target change refreshes the prompt.

This reverses the 2026-08-16 non-goal of not loading `copilot-instructions.md`, but only via the generic include mechanism — Core Agent still does not special-case that filename.

## Prompt

Collapse competing “done” definitions:

- **Mission** owns Orient → Act → Verify. Verify ranking: running surface (if the user asked to change something they can see or a running behavior) > tests > compile (never sufficient).
- **Doing tasks** keeps read-before-edit and honesty. It must not say compile/tests are how you finish.
- **User-facing changes** stays generic: same surface the user sees; reload after process start; don’t claim from source/typecheck.
- **Agent mode behavior** points at the Mission bar, not “compile and run tests before saying done.”
- **Workspace skills** unchanged in spirit: read a matching skill before acting. Tests must still forbid product UI names in Mission.

## Completion gate

`evaluateCompletion` keeps existing error / missing-evidence / stale-evidence checks.

Classify non-mutating evidence:

| Kind | Signals (generic) | Completes a user-facing request? |
|---|---|---|
| `runtime` | launch, screenshot, playwright, CDP, running window/process | yes |
| `test` | test / lint runs that are not typecheck | only if the request is not user-facing |
| `compile` | typecheck / compile / build without tests | never |

A request is user-facing when the objective matches generic words already used in the User-facing section (interface, layout, styling, copy, screen, window, dialog, overlay, visible, login, button, menu, panel). No product names.

Reject `task_complete` when checks are not waived and:

- mutations exist and cited evidence is only `compile`; or
- the request is user-facing and cited evidence has no `runtime`.

If a workspace skill matches the objective, completion also requires a successful `read_file` of that skill path. A skill matches when two significant tokens overlap, or when the request is user-facing and the skill name/description matches `launch`, `playwright`, or `screenshot`.

## Tests

- Include extractor: markdown link, backtick, “read this other file.md”, skip URLs and `..`, skip nested links in included bodies, truncation caps.
- Prompt snapshots: ranked Verify present; “compile and run tests before saying done” gone; still no Chat panel / Agents window in Mission.
- Mission controller: typecheck-only rejected; user-facing + tests-only rejected; user-facing + runtime accepted; matching skill unread rejected; existing rename+`npm test` case still accepted.

## Non-goals

- Product catalog in Core Agent prompts
- Recursing includes (depth > 1)
- Nested `AGENTS.md` discovery
- Nested subagent harness
- Changing Copilot Chat
- Microsoft copyright headers on new files
