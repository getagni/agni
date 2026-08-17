import assert from 'assert';
import { CancellationToken } from '../../../../../../base/common/cancellation.js';
import { URI } from '../../../../../../base/common/uri.js';
import { VSBuffer } from '../../../../../../base/common/buffer.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { IFileService, IFileStat } from '../../../../../../platform/files/common/files.js';
import { IWorkspaceContextService, IWorkspaceFolder } from '../../../../../../platform/workspace/common/workspace.js';
import { IToolInvocation, IToolResultTextPart } from '../../../../chat/common/tools/languageModelToolsService.js';
import { CORE_AGENT_READ_FILE_TOOL_ID } from '../../../common/coreAgentConstants.js';
import { CoreAgentReadFileTool, CoreAgentReadFileToolData } from '../../../common/tools/readFileTool.js';

function getTextContent(result: { content: readonly { kind: string; value?: unknown }[] }): string {
	const part = result.content.find((p): p is IToolResultTextPart => p.kind === 'text');
	return part?.value ?? '';
}

suite('CoreAgent readFileTool', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('tool data is visible in chat with collapsible input/output', () => {
		assert.strictEqual(CoreAgentReadFileToolData.alwaysDisplayInputOutput, true);
		assert.strictEqual(CoreAgentReadFileToolData.toolReferenceName, 'read_file');
		assert.strictEqual(CoreAgentReadFileToolData.id, CORE_AGENT_READ_FILE_TOOL_ID);
		assert.deepStrictEqual(CoreAgentReadFileToolData.inputSchema?.required, ['filePath', 'offset', 'limit']);
	});

	function createTool(opts: {
		isDirectory?: boolean;
		text?: string;
		statError?: Error;
		readFileCalls?: { count: number };
	} = {}) {
		const folderUri = URI.file('/workspace');
		const folder = { uri: folderUri, name: 'workspace' } as IWorkspaceFolder;
		const workspaceService = {
			getWorkspace: () => ({ folders: [folder] }),
		} as IWorkspaceContextService;
		const fileService = {
			async stat() {
				if (opts.statError) {
					throw opts.statError;
				}
				return {
					isDirectory: opts.isDirectory ?? false,
					size: opts.text?.length ?? 100,
				} as IFileStat;
			},
			async readFile() {
				if (opts.readFileCalls) {
					opts.readFileCalls.count++;
				}
				return { value: VSBuffer.fromString(opts.text ?? 'line1\nline2\nline3\nline4') };
			},
		} as unknown as IFileService;
		return new CoreAgentReadFileTool(fileService, workspaceService);
	}

	function invoke(tool: CoreAgentReadFileTool, parameters: unknown) {
		return tool.invoke(
			{ callId: '1', toolId: CORE_AGENT_READ_FILE_TOOL_ID, parameters } as IToolInvocation,
			async () => 0,
			{ report: () => { } },
			CancellationToken.None,
		);
	}

	test('rejects source file reads without offset and tells the model to index first', async () => {
		const readFileCalls = { count: 0 };
		const result = await invoke(createTool({ readFileCalls }), { filePath: 'src/foo.ts' });
		assert.ok(result.toolResultError);
		assert.match(getTextContent(result), /index/i);
		assert.match(getTextContent(result), /offset/i);
		assert.match(getTextContent(result), /src\/foo\.ts/);
		assert.strictEqual(readFileCalls.count, 0);
	});

	test('rejects source file reads that have offset but no limit', async () => {
		const readFileCalls = { count: 0 };
		const result = await invoke(createTool({ readFileCalls }), { filePath: 'src/foo.ts', offset: 1 });
		assert.ok(result.toolResultError);
		assert.match(getTextContent(result), /index/i);
		assert.match(getTextContent(result), /limit/i);
		assert.strictEqual(readFileCalls.count, 0);
	});

	test('rejects python and rust source reads without a range', async () => {
		for (const filePath of ['src/main.py', 'src/lib.rs', 'src/app.tsx']) {
			const result = await invoke(createTool(), { filePath });
			assert.ok(result.toolResultError, filePath);
			assert.match(getTextContent(result), /index/i, filePath);
		}
	});

	test('reads a source file when offset and limit are provided', async () => {
		const result = await invoke(createTool(), { filePath: 'src/foo.ts', offset: 2, limit: 2 });
		assert.ok(!result.toolResultError);
		assert.match(getTextContent(result), /2\|line2/);
		assert.match(getTextContent(result), /3\|line3/);
		assert.doesNotMatch(getTextContent(result), /1\|line1/);
	});

	test('allows unscoped reads of non-indexable files', async () => {
		const result = await invoke(createTool({ text: '{"a":1}' }), { filePath: 'package.json' });
		assert.ok(!result.toolResultError);
		assert.match(getTextContent(result), /\{"a":1\}/);
	});
});
