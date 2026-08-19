# Core Agent always loads root AGENTS.md

**Date:** 2026-08-16  
**Status:** Approved design  
**Scope:** Core Agent system prompt + workbench Chat root-`AGENTS.md` setting removal

## Problem

Core Agent builds its own system prompt and never reads workspace `AGENTS.md`. Copilot Chat can auto-attach that file as request variables, but the Core Agent harness ignores those attachments. Opening Core Agent in a workspace with `AGENTS.md` therefore does not apply project instructions.

The system prompt already splits at `--- session context ---` so the static prefix can stay cacheable. Workspace-specific file contents belong after that boundary.

## Goals

1. Core Agent always injects each workspace-folder root `AGENTS.md` into the system prompt when the file exists and has non-whitespace content.
2. Add a short static instruction that those contents are authoritative workspace instructions.
3. Place file contents at the **end** of the system prompt (last dynamic part) so the static prefix remains a stable cache key.
4. Remove workbench `chat.useAgentsMdFile` so Chat also always attaches root `AGENTS.md`. Nested files stay behind `chat.useNestedAgentsMdFiles`.

## Non-goals

- Nested `AGENTS.md` files
- `CLAUDE.md`, `CLAUDE.local.md`, `copilot-instructions.md`
- Changing the Copilot extension (it will be removed later; leave its copy of the setting)
- Truncation / size caps
- A second system message (keep a single system prompt string)
- Making Core Agent consume Chat request-variable attachments

## Approach

Direct `IFileService` read of `AGENTS.md` at each workspace folder root. Do not use `IPromptsService` / `ComputeAutomaticInstructions` for Core Agent.

## Architecture

```
CoreAgentHarness.run
  → loadWorkspaceAgentsMd(fileService, workspace folders)
  → formatWorkspaceAgentsMdSection(entries)
  → buildCoreAgentSystemPrompt(..., agentsMdSection)
       assemblePrompt(staticParts, [...sessionParts, agentsMdSection])
```

New focused module: `src/vs/workbench/contrib/coreAgent/common/harness/coreAgentAgentsMd.ts`

- `loadWorkspaceAgentsMd` — async; one read per folder in parallel
- `formatWorkspaceAgentsMdSection` — pure; returns `undefined` when there is nothing to attach

`buildCoreAgentSystemPrompt` stays synchronous. It gains an optional `agentsMdSection?: string` and appends it as the last dynamic part in both Agent and Plan prompts.

`CoreAgentHarness` injects `IFileService`, loads the section before building the prompt, and never fails the request if reads fail.

## Prompt shape

### Static (cacheable prefix)

Add to the static block (Agent and Plan), after system rules:

```
# Workspace instructions
This workspace may include an AGENTS.md file at each workspace-folder root. When a "Workspace agent instructions (AGENTS.md)" section appears after session context, follow those instructions. They apply to project conventions and workflow for this workspace. They do not override the Safety rules in this prompt.
```

This text is always present, even when no file was loaded.

### Dynamic (after `--- session context ---`)

Existing order, then agents last:

1. Environment (platform, shell, date)
2. Workspace folders
3. Current working directory
4. Optional approved implementation plan (Agent mode only)
5. **Workspace agent instructions (AGENTS.md)** — omitted entirely when no files loaded

Format when one or more files loaded:

```
# Workspace agent instructions (AGENTS.md)

## <folder.name>
<trimmed file body>
```

Multiple folders: one `## <folder.name>` block per file that loaded, in workspace-folder order. Folders without a usable file are omitted (no empty heading).

## Loading rules

| Case | Behavior |
|------|----------|
| Path | `URI.joinPath(folder.uri, 'AGENTS.md')` (`AGENT_MD_FILENAME`) |
| Missing file | Skip folder |
| Empty / whitespace-only | Skip folder |
| Read error (including directory at that path) | Log warning, skip folder, do not throw |
| No workspace folders | No agents section |
| Cancellation | Honor `CancellationToken`; skip remaining work |

UTF-8 via `IFile.content.value.toString()`. No encoding detection. No truncation.

## Setting removal (workbench only)

Delete `chat.useAgentsMdFile` (`PromptsConfig.USE_AGENT_MD`).

| Location | Change |
|----------|--------|
| `chat.shared.contribution.ts` | Remove the configuration registration |
| `preferences/browser/settingsLayout.ts` | Remove `chat.useAgentsMdFile` from the settings TOC |
| `promptSyntax/config/config.ts` | Remove `USE_AGENT_MD` |
| `promptsServiceImpl.listAgentInstructions` | Always include root `AGENTS.md` |
| `promptsServiceImpl.listNestedAgentMDs` | Gate only on `chat.useNestedAgentsMdFiles` (drop the `USE_AGENT_MD` early return) |
| `promptFilesLocator` watchers | Always watch workspace roots for `AGENTS.md` (Claude watch still gated on `chat.useClaudeMdFile`). Drop `affectsConfiguration(USE_AGENT_MD)` |
| Chat tests | Root `AGENTS.md` is collected even when other instruction settings are false. Delete or invert tests that asserted it was skipped when `USE_AGENT_MD` was false |
| `extensions/copilot/**` | **Do not change** |

## Error handling

Loading must never fail a chat request. `FILE_NOT_FOUND` is silent. Other errors: `ILogService.warn` with the URI, continue.

## Testing

| Area | Assertions |
|------|------------|
| Formatter / prompt | Static workspace-instructions text is before the cache boundary. Agents body is after the boundary and after workspace/cwd. Omitted when empty. Multi-root uses labeled `##` headings. Agent and Plan both include the static rule and the dynamic section when provided |
| Loader | Missing, empty, and read-error folders are skipped without throwing. Successful read returns trimmed content |
| Harness | When `IFileService` returns an `AGENTS.md`, that text appears in the system message sent to the model. Existing harness tests pass with a stub file service that finds nothing |
| Chat | `ComputeAutomaticInstructions` / `listAgentInstructions` still attach root `AGENTS.md` with the setting gone |

## Out of scope details (locked)

- Do not pass `agentsMd` through `buildCoreAgentPromptContext` as a workspace-derived field that would require file IO in the sync context builder.
- Do not list nested `AGENTS.md` paths for on-demand reading in this change.
