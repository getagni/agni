# Core Agent AGENTS.md Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Core Agent always injects each workspace-folder root `AGENTS.md` at the end of its system prompt, and workbench Chat always attaches root `AGENTS.md` (remove `chat.useAgentsMdFile`).

**Architecture:** A small loader reads `AGENTS.md` via `IFileService` per workspace folder. A pure formatter builds the dynamic suffix. Static “follow AGENTS.md” rules stay in the cacheable prompt prefix. The harness loads files, then the existing `assemblePrompt` puts agents content last after `--- session context ---`. Copilot extension is not touched.

**Tech Stack:** TypeScript, VS Code workbench `coreAgent` + chat prompt config, unit tests via `./scripts/test.sh --run <path>`.

**Spec:** `docs/superpowers/specs/2026-08-16-core-agent-agents-md-design.md`

---

## File structure

```
src/vs/workbench/contrib/coreAgent/common/harness/
├── coreAgentAgentsMd.ts                          # NEW: load + format
├── coreAgentHarness.ts                           # inject IFileService, load before prompt
├── coreAgentPromptBuilder.ts                     # pass agentsMdSection on context
└── prompts/
    ├── coreAgentPromptShared.ts                  # agentsMdSection on context type
    ├── coreAgentAgentModePrompt.ts               # static section + last dynamic part
    ├── coreAgentPlanModePrompt.ts                # same
    └── sections/workspaceInstructions.ts         # NEW: static rule

src/vs/workbench/contrib/coreAgent/test/common/harness/
├── coreAgentAgentsMd.test.ts                     # NEW
├── coreAgentPromptSnapshots.test.ts              # static-before / body-after boundary
└── coreAgentHarness.test.ts                      # system message contains file body

Workbench setting removal:
- src/vs/workbench/contrib/chat/common/promptSyntax/config/config.ts
- src/vs/workbench/contrib/chat/browser/chat.shared.contribution.ts
- src/vs/workbench/contrib/preferences/browser/settingsLayout.ts
- src/vs/workbench/contrib/chat/common/promptSyntax/service/promptsServiceImpl.ts
- src/vs/workbench/contrib/chat/common/promptSyntax/utils/promptFilesLocator.ts
- src/vs/workbench/contrib/chat/test/common/promptSyntax/computeAutomaticInstructions.test.ts
- src/vs/workbench/contrib/chat/test/common/promptSyntax/service/promptsService.test.ts
```

Do **not** add Microsoft copyright headers to new files. Do **not** edit `extensions/copilot/**`.

---

### Task 1: Format AGENTS.md section (pure)

**Files:**
- Create: `src/vs/workbench/contrib/coreAgent/test/common/harness/coreAgentAgentsMd.test.ts`
- Create: `src/vs/workbench/contrib/coreAgent/common/harness/coreAgentAgentsMd.ts`

- [ ] **Step 1: Write the failing tests**

```typescript
import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { formatWorkspaceAgentsMdSection } from '../../../common/harness/coreAgentAgentsMd.js';

suite('CoreAgent AGENTS.md', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('format returns undefined when there are no entries', () => {
		assert.strictEqual(formatWorkspaceAgentsMdSection([]), undefined);
	});

	test('format labels each folder and uses the spec heading', () => {
		const section = formatWorkspaceAgentsMdSection([
			{ folderName: 'vscode', content: 'Use the launch skill.' },
			{ folderName: 'docs', content: 'Keep specs in docs/superpowers.' },
		]);
		assert.ok(section);
		assert.match(section, /^# Workspace agent instructions \(AGENTS\.md\)/);
		assert.match(section, /## vscode\nUse the launch skill\./);
		assert.match(section, /## docs\nKeep specs in docs\/superpowers\./);
	});
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `./scripts/test.sh --run src/vs/workbench/contrib/coreAgent/test/common/harness/coreAgentAgentsMd.test.ts`

Expected: FAIL (module or `formatWorkspaceAgentsMdSection` missing).

- [ ] **Step 3: Write minimal implementation**

```typescript
export interface IWorkspaceAgentsMdEntry {
	readonly folderName: string;
	readonly content: string;
}

export function formatWorkspaceAgentsMdSection(entries: readonly IWorkspaceAgentsMdEntry[]): string | undefined {
	if (entries.length === 0) {
		return undefined;
	}
	const blocks = entries.map(entry => `## ${entry.folderName}\n${entry.content}`);
	return ['# Workspace agent instructions (AGENTS.md)', ...blocks].join('\n\n');
}
```

- [ ] **Step 4: Run tests and make sure they pass**

Run: `./scripts/test.sh --run src/vs/workbench/contrib/coreAgent/test/common/harness/coreAgentAgentsMd.test.ts`

Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/vs/workbench/contrib/coreAgent/common/harness/coreAgentAgentsMd.ts \
  src/vs/workbench/contrib/coreAgent/test/common/harness/coreAgentAgentsMd.test.ts
git commit -m "$(cat <<'EOF'
Add AGENTS.md section formatter for Core Agent prompts.

EOF
)"
```

---

### Task 2: Static workspace-instructions rule + append section last

**Files:**
- Create: `src/vs/workbench/contrib/coreAgent/common/harness/prompts/sections/workspaceInstructions.ts`
- Modify: `src/vs/workbench/contrib/coreAgent/common/harness/prompts/coreAgentPromptShared.ts` (`ICoreAgentPromptContext`)
- Modify: `src/vs/workbench/contrib/coreAgent/common/harness/prompts/coreAgentAgentModePrompt.ts`
- Modify: `src/vs/workbench/contrib/coreAgent/common/harness/prompts/coreAgentPlanModePrompt.ts`
- Modify: `src/vs/workbench/contrib/coreAgent/common/harness/coreAgentPromptBuilder.ts`
- Modify: `src/vs/workbench/contrib/coreAgent/test/common/harness/coreAgentPromptSnapshots.test.ts`
- Modify: `src/vs/workbench/contrib/coreAgent/test/common/harness/coreAgentPromptSections.test.ts`

- [ ] **Step 1: Write the failing tests**

Add to `coreAgentPromptSections.test.ts`:

```typescript
import { buildWorkspaceInstructionsSection } from '../../../common/harness/prompts/sections/workspaceInstructions.js';

test('workspace instructions tell the model to follow AGENTS.md after session context', () => {
	const section = buildWorkspaceInstructionsSection();
	assert.match(section, /# Workspace instructions/);
	assert.match(section, /AGENTS\.md/);
	assert.match(section, /session context/);
	assert.match(section, /do not override the Safety rules/i);
});
```

Add to `coreAgentPromptSnapshots.test.ts` (import `formatWorkspaceAgentsMdSection`):

```typescript
test('agent prompt keeps workspace instructions static and AGENTS.md after the boundary', () => {
	const context = {
		...buildCoreAgentPromptContext(workspaceService, undefined),
		agentsMdSection: formatWorkspaceAgentsMdSection([
			{ folderName: 'vscode', content: 'Always use scripts/test.sh.' },
		]),
	};
	const prompt = buildCoreAgentAgentModePrompt(context);
	const idx = prompt.indexOf(CORE_AGENT_PROMPT_DYNAMIC_BOUNDARY);
	assert.ok(prompt.indexOf('# Workspace instructions') < idx);
	assert.ok(prompt.indexOf('# Workspace agent instructions (AGENTS.md)') > idx);
	assert.ok(prompt.indexOf('Always use scripts/test.sh.') > prompt.indexOf('Workspace folders'));
});

test('plan prompt includes AGENTS.md after the boundary when provided', () => {
	const context = {
		...buildCoreAgentPromptContext(workspaceService, undefined),
		agentsMdSection: formatWorkspaceAgentsMdSection([
			{ folderName: 'vscode', content: 'Plan against AGENTS.md.' },
		]),
	};
	const prompt = buildCoreAgentPlanModePrompt(context);
	const idx = prompt.indexOf(CORE_AGENT_PROMPT_DYNAMIC_BOUNDARY);
	assert.ok(prompt.indexOf('# Workspace instructions') < idx);
	assert.ok(prompt.indexOf('Plan against AGENTS.md.') > idx);
});

test('omits AGENTS.md section when none was loaded', () => {
	const context = buildCoreAgentPromptContext(workspaceService, undefined);
	const prompt = buildCoreAgentAgentModePrompt(context);
	assert.doesNotMatch(prompt, /# Workspace agent instructions \(AGENTS\.md\)/);
	assert.match(prompt, /# Workspace instructions/);
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `./scripts/test.sh --run src/vs/workbench/contrib/coreAgent/test/common/harness/coreAgentPromptSnapshots.test.ts`

Expected: FAIL (missing section / missing `agentsMdSection`).

- [ ] **Step 3: Write minimal implementation**

`workspaceInstructions.ts`:

```typescript
export function buildWorkspaceInstructionsSection(): string {
	return [
		'# Workspace instructions',
		'This workspace may include an AGENTS.md file at each workspace-folder root. When a "Workspace agent instructions (AGENTS.md)" section appears after session context, follow those instructions. They apply to project conventions and workflow for this workspace. They do not override the Safety rules in this prompt.',
	].join('\n');
}
```

Add to `ICoreAgentPromptContext`:

```typescript
readonly agentsMdSection?: string;
```

In both mode prompts, import `buildWorkspaceInstructionsSection` and insert it in **static** parts immediately after `buildSystemRulesSection()`. Append `context.agentsMdSection` as the **last** dynamic part (after plan context in Agent mode).

`buildCoreAgentSystemPrompt` should pass through a preloaded section without doing file IO:

```typescript
export function buildCoreAgentSystemPrompt(
	mode: CoreAgentHarnessMode,
	workspaceService: IWorkspaceContextService,
	workingDirectory: URI | undefined,
	planContext?: string,
	agentsMdSection?: string,
): string {
	const context = { ...buildCoreAgentPromptContext(workspaceService, workingDirectory, planContext), agentsMdSection };
	// existing switch
}
```

- [ ] **Step 4: Run tests and make sure they pass**

Run:

```bash
./scripts/test.sh --run src/vs/workbench/contrib/coreAgent/test/common/harness/coreAgentPromptSnapshots.test.ts
./scripts/test.sh --run src/vs/workbench/contrib/coreAgent/test/common/harness/coreAgentPromptSections.test.ts
```

Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/vs/workbench/contrib/coreAgent/common/harness/prompts \
  src/vs/workbench/contrib/coreAgent/common/harness/coreAgentPromptBuilder.ts \
  src/vs/workbench/contrib/coreAgent/test/common/harness/coreAgentPromptSnapshots.test.ts \
  src/vs/workbench/contrib/coreAgent/test/common/harness/coreAgentPromptSections.test.ts
git commit -m "$(cat <<'EOF'
Put AGENTS.md after Core Agent session context for prompt caching.

EOF
)"
```

---

### Task 3: Load root AGENTS.md per workspace folder

**Files:**
- Modify: `src/vs/workbench/contrib/coreAgent/common/harness/coreAgentAgentsMd.ts`
- Modify: `src/vs/workbench/contrib/coreAgent/test/common/harness/coreAgentAgentsMd.test.ts`

- [ ] **Step 1: Write the failing tests**

Add imports: `URI`, `VSBuffer`, `CancellationToken`, `FileOperationError`, `FileOperationResult`, `IFileService`, `ILogService`, `IWorkspaceFolder`, `loadWorkspaceAgentsMd`.

```typescript
function folder(name: string, path: string): IWorkspaceFolder {
	return { name, uri: URI.file(path) } as IWorkspaceFolder;
}

function fileServiceWith(files: Record<string, string | Error>): IFileService {
	return {
		readFile: async (uri: URI) => {
			const value = files[uri.fsPath];
			if (value instanceof Error) {
				throw value;
			}
			if (typeof value === 'string') {
				return { value: VSBuffer.fromString(value) };
			}
			throw new FileOperationError('not found', FileOperationResult.FILE_NOT_FOUND);
		},
	} as IFileService;
}

test('load skips missing, empty, and failed reads without throwing', async () => {
	const warnings: string[] = [];
	const entries = await loadWorkspaceAgentsMd(
		fileServiceWith({
			'/a/AGENTS.md': '  Follow A.  ',
			'/b/AGENTS.md': '   \n',
			'/c/AGENTS.md': new FileOperationError('is a directory', FileOperationResult.FILE_IS_DIRECTORY),
		}),
		[folder('a', '/a'), folder('b', '/b'), folder('c', '/c'), folder('d', '/d')],
		{ warn: (msg: string) => warnings.push(String(msg)) } as ILogService,
		CancellationToken.None,
	);
	assert.deepStrictEqual(entries, [{ folderName: 'a', content: 'Follow A.' }]);
	assert.ok(warnings.some(w => /\/c\/AGENTS\.md/.test(w)));
});
```

`/d` has no map entry → `FILE_NOT_FOUND` → silent skip (no warning required). `/b` empty → skip. `/c` other error → warn + skip.

- [ ] **Step 2: Run test to verify it fails**

Run: `./scripts/test.sh --run src/vs/workbench/contrib/coreAgent/test/common/harness/coreAgentAgentsMd.test.ts`

Expected: FAIL (`loadWorkspaceAgentsMd` missing).

- [ ] **Step 3: Write minimal implementation**

Import `AGENT_MD_FILENAME` from `../../../chat/common/promptSyntax/config/promptFileLocations.js`.

```typescript
export async function loadWorkspaceAgentsMd(
	fileService: IFileService,
	folders: readonly IWorkspaceFolder[],
	logService: ILogService,
	token: CancellationToken,
): Promise<IWorkspaceAgentsMdEntry[]> {
	const entries = await Promise.all(folders.map(async (workspaceFolder): Promise<IWorkspaceAgentsMdEntry | undefined> => {
		if (token.isCancellationRequested) {
			return undefined;
		}
		const uri = URI.joinPath(workspaceFolder.uri, AGENT_MD_FILENAME);
		try {
			const file = await fileService.readFile(uri, undefined, token);
			const content = file.value.toString().trim();
			if (!content) {
				return undefined;
			}
			return { folderName: workspaceFolder.name, content };
		} catch (err) {
			if (err instanceof FileOperationError && err.fileOperationResult === FileOperationResult.FILE_NOT_FOUND) {
				return undefined;
			}
			logService.warn(`[CoreAgent] Failed to read ${uri.toString()}`, err);
			return undefined;
		}
	}));
	return entries.filter((entry): entry is IWorkspaceAgentsMdEntry => !!entry);
}
```

- [ ] **Step 4: Run tests and make sure they pass**

Run: `./scripts/test.sh --run src/vs/workbench/contrib/coreAgent/test/common/harness/coreAgentAgentsMd.test.ts`

Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/vs/workbench/contrib/coreAgent/common/harness/coreAgentAgentsMd.ts \
  src/vs/workbench/contrib/coreAgent/test/common/harness/coreAgentAgentsMd.test.ts
git commit -m "$(cat <<'EOF'
Load workspace-root AGENTS.md files for Core Agent.

EOF
)"
```

---

### Task 4: Wire loader into the harness

**Files:**
- Modify: `src/vs/workbench/contrib/coreAgent/common/harness/coreAgentHarness.ts`
- Modify: `src/vs/workbench/contrib/coreAgent/test/common/harness/coreAgentHarness.test.ts`

Existing tests construct `CoreAgentHarness` with five positional stubs. Adding `@IFileService` **before** `@ILogService` means every `new CoreAgentHarness(...)` must pass a file-service stub as the 5th argument and log as the 6th.

- [ ] **Step 1: Write the failing test**

Add a helper at the bottom of the harness test file (or top of suite):

```typescript
function missingAgentsMdFileService(): IFileService {
	return {
		readFile: async () => {
			throw new FileOperationError('not found', FileOperationResult.FILE_NOT_FOUND);
		},
	} as IFileService;
}
```

Update **all existing** `new CoreAgentHarness(...)` calls: insert `missingAgentsMdFileService()` before the log stub so they keep passing.

Then add:

```typescript
test('run appends loaded AGENTS.md to the system prompt', async () => {
	let systemPrompt = '';
	/* eslint-disable local/code-no-any-casts */
	const harness = new CoreAgentHarness(
		{
			sendChatRequest: async (_id: unknown, _ext: unknown, messages: { role: number; content: { type: string; value: string }[] }[]) => {
				systemPrompt = messages[0]?.content[0]?.value ?? '';
				return createMockResponse([{ type: 'text', value: 'Done.' }]);
			},
			lookupLanguageModel: () => ({ capabilities: { toolCalling: true } }) as ILanguageModelChatMetadata,
		} as any,
		testDisposables.add(new MockLanguageModelToolsService()),
		{
			getSession: () => ({
				getRequests: () => [{ id: 'req-1', modeInfo: { kind: ChatModeKind.Agent } }],
			}),
		} as any,
		{
			getWorkspace: () => ({
				folders: [{ name: 'vscode', uri: URI.file('/ws') }],
			}),
		} as any,
		{
			readFile: async () => ({ value: VSBuffer.fromString('Use the launch skill.') }),
		} as IFileService,
		{ error: () => { }, warn: () => { } } as any,
	);
	/* eslint-enable local/code-no-any-casts */

	await harness.run({
		sessionResource: URI.parse('chat:/session'),
		requestId: 'req-1',
		agentId: 'core-agent.hello',
		message: 'hello',
		variables: { variables: [] },
		location: 0 as any,
	}, () => { }, [], CancellationToken.None);

	assert.match(systemPrompt, /# Workspace agent instructions \(AGENTS\.md\)/);
	assert.match(systemPrompt, /Use the launch skill\./);
	const boundary = systemPrompt.indexOf(CORE_AGENT_PROMPT_DYNAMIC_BOUNDARY);
	assert.ok(systemPrompt.indexOf('Use the launch skill.') > boundary);
});
```

Import `VSBuffer`, `IFileService`, `FileOperationError`, `FileOperationResult`, `CORE_AGENT_PROMPT_DYNAMIC_BOUNDARY`.

- [ ] **Step 2: Run test to verify it fails**

Run: `./scripts/test.sh --run src/vs/workbench/contrib/coreAgent/test/common/harness/coreAgentHarness.test.ts`

Expected: FAIL (constructor arity or system prompt missing agents body).

- [ ] **Step 3: Write minimal implementation**

In `coreAgentHarness.ts`:

```typescript
@IFileService private readonly _fileService: IFileService,
```

placed after `_workspaceContextService` and before `_logService`.

Before `buildCoreAgentSystemPrompt`:

```typescript
const agentsMdSection = formatWorkspaceAgentsMdSection(
	await loadWorkspaceAgentsMd(
		this._fileService,
		this._workspaceContextService.getWorkspace().folders,
		this._logService,
		token,
	),
);
const systemPrompt = buildCoreAgentSystemPrompt(
	mode,
	this._workspaceContextService,
	request.workingDirectory,
	planContext,
	agentsMdSection,
);
```

Loading must not be wrapped in a way that can fail the request; `loadWorkspaceAgentsMd` already swallows errors.

- [ ] **Step 4: Run tests and make sure they pass**

Run: `./scripts/test.sh --run src/vs/workbench/contrib/coreAgent/test/common/harness/coreAgentHarness.test.ts`

Expected: PASS (existing tests + new test).

- [ ] **Step 5: Commit**

```bash
git add src/vs/workbench/contrib/coreAgent/common/harness/coreAgentHarness.ts \
  src/vs/workbench/contrib/coreAgent/test/common/harness/coreAgentHarness.test.ts
git commit -m "$(cat <<'EOF'
Inject workspace AGENTS.md into the Core Agent system prompt.

EOF
)"
```

---

### Task 5: Remove workbench `chat.useAgentsMdFile`

**Files:**
- Modify: `src/vs/workbench/contrib/chat/common/promptSyntax/config/config.ts` — delete `USE_AGENT_MD`
- Modify: `src/vs/workbench/contrib/chat/browser/chat.shared.contribution.ts` — delete the `[PromptsConfig.USE_AGENT_MD]` configuration block
- Modify: `src/vs/workbench/contrib/preferences/browser/settingsLayout.ts` — remove `'chat.useAgentsMdFile'` from the settings TOC
- Modify: `src/vs/workbench/contrib/chat/common/promptSyntax/service/promptsServiceImpl.ts`
- Modify: `src/vs/workbench/contrib/chat/common/promptSyntax/utils/promptFilesLocator.ts`
- Modify: `src/vs/workbench/contrib/chat/test/common/promptSyntax/computeAutomaticInstructions.test.ts`
- Modify: `src/vs/workbench/contrib/chat/test/common/promptSyntax/service/promptsService.test.ts`

Do **not** change `extensions/copilot/**`.

- [ ] **Step 1: Update Chat tests first (they encode the new always-on behavior)**

In `computeAutomaticInstructions.test.ts`:

1. Keep `setUserConfiguration(PromptsConfig.USE_AGENT_MD, false)` **only** on `should not collect when settings are disabled` until production always-on lands (otherwise the new assertion can pass immediately because the setting still defaults to `true`).
2. Delete the inner block in the earlier test that set `USE_AGENT_MD` to `false` and asserted `Should not include AGENTS.md`.
3. Change `should not collect when settings are disabled` so applying-instructions and copilot-instructions stay off, but **root `AGENTS.md` is still collected**:

```typescript
assert.ok(!paths.includes(`${rootFolder}/.github/instructions/typescript.instructions.md`));
assert.ok(!paths.includes(`${rootFolder}/.github/copilot-instructions.md`));
assert.ok(paths.includes(`${rootFolder}/AGENTS.md`), 'Should include AGENTS.md even when other instruction settings are disabled');
```

Replace `assert.strictEqual(instructionFiles.length, 0, ...)` with the path assertions above (filter `isPromptFileVariableEntry` and map paths the same way as neighboring tests).

In `promptsService.test.ts`, remove `setUserConfiguration(PromptsConfig.USE_AGENT_MD, true)` (default is always-on).

- [ ] **Step 2: Run Chat tests to verify they fail**

Run:

```bash
./scripts/test.sh --run src/vs/workbench/contrib/chat/test/common/promptSyntax/computeAutomaticInstructions.test.ts
```

Expected: FAIL on the always-include `AGENTS.md` assertion while the setting still exists / still defaults but the false-setting path still skips — **or** compile errors after removing `USE_AGENT_MD` references in tests if you already deleted the constant. Prefer: change tests first while the constant still exists so the new assertion fails because collection still honors `false`. If you already removed the constant, tests fail to compile until production code is updated; then run Step 4 immediately.

Expected red: that test still sets `USE_AGENT_MD` false, so `AGENTS.md` is missing until Step 3. After production always-on PASSES, delete every remaining `PromptsConfig.USE_AGENT_MD` test helper call and the constant.

- [ ] **Step 3: Production always-on + delete the setting**

`listNestedAgentMDs` — drop the `USE_AGENT_MD` early return; keep only `USE_NESTED_AGENT_MD`.

`listAgentInstructions` — always `rootFiles.push({ fileName: AGENT_MD_FILENAME, type: AgentInstructionFileType.agentsMd })`. Remove the `useAgentMD` branch and the “disabled via configuration” log.

`promptFilesLocator` `updateWatchers`:

- Always `addWatch(workspaceRoot)` (AGENTS.md at root).
- Keep Claude/Copilot watches gated on their settings.
- Remove `e.affectsConfiguration(PromptsConfig.USE_AGENT_MD)`.

Then delete `PromptsConfig.USE_AGENT_MD`, the contribution registration, and the settings TOC entry.

Grep to confirm no remaining workbench references:

```bash
rg "USE_AGENT_MD|useAgentsMdFile" src/vs --glob '!**/extensions/copilot/**'
```

Expected: no matches under `src/vs` (copilot extension may still mention the key; leave it).

- [ ] **Step 4: Run tests and make sure they pass**

```bash
./scripts/test.sh --run src/vs/workbench/contrib/chat/test/common/promptSyntax/computeAutomaticInstructions.test.ts
./scripts/test.sh --run src/vs/workbench/contrib/chat/test/common/promptSyntax/service/promptsService.test.ts
./scripts/test.sh --run src/vs/workbench/contrib/coreAgent/test/common/harness/coreAgentAgentsMd.test.ts
./scripts/test.sh --run src/vs/workbench/contrib/coreAgent/test/common/harness/coreAgentPromptSnapshots.test.ts
./scripts/test.sh --run src/vs/workbench/contrib/coreAgent/test/common/harness/coreAgentHarness.test.ts
```

Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/vs/workbench/contrib/chat src/vs/workbench/contrib/preferences/browser/settingsLayout.ts
git commit -m "$(cat <<'EOF'
Always attach root AGENTS.md and remove chat.useAgentsMdFile.

EOF
)"
```

---

## Verification

After all tasks:

1. Unit tests listed in Task 5 Step 4 are green.
2. Manual: launch workbench, open this repo, start Core Agent, enable `CUSTOM_LLM` debug if needed, confirm the system prompt log contains this repo’s `AGENTS.md` body after `--- session context ---`.
