import assert from 'assert';
import { CancellationToken } from '../../../../../../base/common/cancellation.js';
import { URI } from '../../../../../../base/common/uri.js';
import { VSBuffer } from '../../../../../../base/common/buffer.js';
import { CancellationError } from '../../../../../../base/common/errors.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { FileOperationError, FileOperationResult, IFileService } from '../../../../../../platform/files/common/files.js';
import { ILogService } from '../../../../../../platform/log/common/log.js';
import { IWorkspaceFolder } from '../../../../../../platform/workspace/common/workspace.js';
import {
	extractAgentsMdIncludeHrefs,
	formatWorkspaceAgentsMdSection,
	loadWorkspaceAgentsMd,
	resolveAgentsMdIncludeUri,
} from '../../../common/harness/coreAgentAgentsMd.js';
import { CORE_AGENT_AGENTS_MD_INCLUDE_MAX_BYTES } from '../../../common/coreAgentConstants.js';

function folder(name: string, path: string): IWorkspaceFolder {
	return { name, uri: URI.file(path) } as IWorkspaceFolder;
}

function fileServiceWith(files: Record<string, string | Error>): IFileService {
	return {
		readFile: async (uri: URI) => {
			const value = files[uri.path];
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

	test('load skips missing, empty, and failed reads without throwing', async () => {
		const warnings: string[] = [];
		const entries = await loadWorkspaceAgentsMd(
			fileServiceWith({
				'/a/AGENTS.md': '  Follow A.  ',
				'/b/AGENTS.md': '   \n',
				'/c/AGENTS.md': new FileOperationError('is a directory', FileOperationResult.FILE_IS_DIRECTORY),
			}),
			[folder('a', '/a'), folder('b', '/b'), folder('c', '/c'), folder('d', '/d')],
			{ warn: (msg: string) => { warnings.push(String(msg)); } } as ILogService,
			CancellationToken.None,
		);
		assert.deepStrictEqual(entries, [{ folderName: 'a', content: 'Follow A.' }]);
		assert.strictEqual(warnings.length, 1);
		assert.ok(warnings.some(w => /\/c\/AGENTS\.md/.test(w)));
	});

	test('load silently skips cancelled reads without warning', async () => {
		const warnings: string[] = [];
		const entries = await loadWorkspaceAgentsMd(
			fileServiceWith({
				'/a/AGENTS.md': new CancellationError(),
			}),
			[folder('a', '/a')],
			{ warn: (msg: string) => { warnings.push(String(msg)); } } as ILogService,
			CancellationToken.None,
		);
		assert.deepStrictEqual(entries, []);
		assert.strictEqual(warnings.length, 0);
	});

	test('extracts markdown links, backtick paths, and referential instruction files', () => {
		assert.deepStrictEqual(
			extractAgentsMdIncludeHrefs('See the [guide](.github/copilot-instructions.md) and `docs/rules.md`.'),
			['.github/copilot-instructions.md', 'docs/rules.md'],
		);
		assert.deepStrictEqual(
			extractAgentsMdIncludeHrefs('Please read this other file.md before editing.'),
			['file.md'],
		);
	});

	test('skips urls, absolute paths, non-instruction files, and fenced examples', () => {
		assert.deepStrictEqual(
			extractAgentsMdIncludeHrefs([
				'See https://example.com/guide.md and [remote](https://example.com/a.md).',
				'Also `/etc/passwd.md` and `src/foo.ts`.',
				'```',
				'read ignored.md',
				'```',
			].join('\n')),
			[],
		);
	});

	test('rejects include hrefs that escape the workspace folder', () => {
		assert.strictEqual(resolveAgentsMdIncludeUri(URI.file('/ws'), '../secret.md'), undefined);
		assert.ok(resolveAgentsMdIncludeUri(URI.file('/ws'), '.github/copilot-instructions.md'));
	});

	test('load inlines depth-1 includes and ignores nested pointers', async () => {
		const entries = await loadWorkspaceAgentsMd(
			fileServiceWith({
				'/ws/AGENTS.md': 'Follow [instructions](.github/notes.md).',
				'/ws/.github/notes.md': 'Root architecture.\n\nSee [nested](nested.md).',
				'/ws/.github/nested.md': 'Must not be inlined.',
			}),
			[folder('ws', '/ws')],
			{ warn: () => { } } as unknown as ILogService,
			CancellationToken.None,
		);
		assert.strictEqual(entries.length, 1);
		assert.deepStrictEqual(entries[0]?.includes?.map(include => include.relativePath), ['.github/notes.md']);
		assert.match(entries[0]?.includes?.[0]?.content ?? '', /Root architecture/);
		assert.doesNotMatch(formatWorkspaceAgentsMdSection(entries) ?? '', /Must not be inlined/);
		assert.match(formatWorkspaceAgentsMdSection(entries) ?? '', /Included from AGENTS\.md: \.github\/notes\.md/);
	});

	test('truncates oversized includes', async () => {
		const oversized = 'x'.repeat(CORE_AGENT_AGENTS_MD_INCLUDE_MAX_BYTES + 50);
		const entries = await loadWorkspaceAgentsMd(
			fileServiceWith({
				'/ws/AGENTS.md': 'Read `big.md`.',
				'/ws/big.md': oversized,
			}),
			[folder('ws', '/ws')],
			{ warn: () => { } } as unknown as ILogService,
			CancellationToken.None,
		);
		assert.strictEqual(entries[0]?.includes?.[0]?.truncated, true);
		assert.match(entries[0]?.includes?.[0]?.content ?? '', /\[truncated\]/);
	});
});
