import assert from 'assert';
import { CancellationToken } from '../../../../../../base/common/cancellation.js';
import { URI } from '../../../../../../base/common/uri.js';
import { VSBuffer } from '../../../../../../base/common/buffer.js';
import { CancellationError } from '../../../../../../base/common/errors.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { FileOperationError, FileOperationResult, IFileService } from '../../../../../../platform/files/common/files.js';
import { ILogService } from '../../../../../../platform/log/common/log.js';
import { IWorkspaceFolder } from '../../../../../../platform/workspace/common/workspace.js';
import { formatWorkspaceAgentsMdSection, loadWorkspaceAgentsMd } from '../../../common/harness/coreAgentAgentsMd.js';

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
});
