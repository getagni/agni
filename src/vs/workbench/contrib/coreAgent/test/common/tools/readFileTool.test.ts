import assert from 'assert';
import { CancellationToken } from '../../../../../../base/common/cancellation.js';
import { URI } from '../../../../../../base/common/uri.js';
import { VSBuffer } from '../../../../../../base/common/buffer.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { ITreeSitterLibraryService } from '../../../../../../editor/common/services/treeSitter/treeSitterLibraryService.js';
import { IFileService, IFileStat } from '../../../../../../platform/files/common/files.js';
import { IWorkspaceContextService, IWorkspaceFolder } from '../../../../../../platform/workspace/common/workspace.js';
import { IToolInvocation, IToolResultTextPart } from '../../../../chat/common/tools/languageModelToolsService.js';
import { IIndexSyntaxNode } from '../../../common/codeIndex/indexSyntaxNode.js';
import { CORE_AGENT_INDEX_FILE_MAX_BYTES, CORE_AGENT_READ_FILE_TOOL_ID } from '../../../common/coreAgentConstants.js';
import { CoreAgentReadFileTool, CoreAgentReadFileToolData } from '../../../common/tools/readFileTool.js';
import { FakeIndexNode, ident } from '../codeIndex/fakeIndexNode.js';

function getTextContent(result: { content: readonly { kind: string; value?: unknown }[] }): string {
	const part = result.content.find((p): p is IToolResultTextPart => p.kind === 'text');
	return part?.value ?? '';
}

function functionRoot(name = 'main'): IIndexSyntaxNode {
	const root = new FakeIndexNode('program', '', 1, 5);
	const fn = new FakeIndexNode('function_declaration', `function ${name}() {}`, 1, 3);
	fn.add(ident(name, 1), 'name');
	fn.add(new FakeIndexNode('formal_parameters', '()', 1), 'parameters');
	root.add(fn);
	return root;
}

suite('CoreAgent readFileTool', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('tool data is visible in chat with collapsible input/output', () => {
		assert.strictEqual(CoreAgentReadFileToolData.alwaysDisplayInputOutput, true);
		assert.strictEqual(CoreAgentReadFileToolData.toolReferenceName, 'read_file');
		assert.strictEqual(CoreAgentReadFileToolData.id, CORE_AGENT_READ_FILE_TOOL_ID);
		assert.deepStrictEqual(CoreAgentReadFileToolData.inputSchema?.required, ['filePath']);
	});

	function createTool(opts: {
		isDirectory?: boolean;
		text?: string;
		size?: number;
		statError?: Error;
		readFileCalls?: { count: number };
		root?: IIndexSyntaxNode;
		parseCalls?: { count: number };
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
					size: opts.size ?? opts.text?.length ?? 100,
				} as IFileStat;
			},
			async readFile() {
				if (opts.readFileCalls) {
					opts.readFileCalls.count++;
				}
				return { value: VSBuffer.fromString(opts.text ?? 'line1\nline2\nline3\nline4') };
			},
		} as unknown as IFileService;
		const parser = {
			async parse(): Promise<IIndexSyntaxNode | undefined> {
				if (opts.parseCalls) {
					opts.parseCalls.count++;
				}
				return opts.root;
			},
		};
		return new CoreAgentReadFileTool(parser, fileService, workspaceService, {} as ITreeSitterLibraryService);
	}

	function invoke(tool: CoreAgentReadFileTool, parameters: unknown) {
		return tool.invoke(
			{ callId: '1', toolId: CORE_AGENT_READ_FILE_TOOL_ID, parameters } as IToolInvocation,
			async () => 0,
			{ report: () => { } },
			CancellationToken.None,
		);
	}

	test('reads a small source file without requiring a range', async () => {
		const parseCalls = { count: 0 };
		const result = await invoke(createTool({ text: 'line1\nline2\nline3', parseCalls }), { filePath: 'src/foo.ts' });
		assert.ok(!result.toolResultError);
		assert.match(getTextContent(result), /1\|line1/);
		assert.strictEqual(parseCalls.count, 0);
	});

	test('returns a skeleton for unscoped large source files', async () => {
		const huge = Array.from({ length: 400 }, (_, i) => `line${i}`).join('\n');
		const result = await invoke(createTool({ text: huge, root: functionRoot() }), { filePath: 'src/foo.ts' });
		assert.ok(!result.toolResultError);
		const text = getTextContent(result);
		assert.match(text, /status: ok/);
		assert.match(text, /Skeleton of src\/foo\.ts \(400 lines\)/);
		assert.match(text, /fns:/);
		assert.match(text, /main\(\) \[1-3\]/);
		assert.doesNotMatch(text, /retryable/);
		assert.doesNotMatch(text, /call index/i);
	});

	test('falls back to a truncated window when indexing fails', async () => {
		const huge = Array.from({ length: 400 }, (_, i) => `line${i}`).join('\n');
		const result = await invoke(createTool({ text: huge }), { filePath: 'src/foo.ts' });
		assert.ok(!result.toolResultError);
		const text = getTextContent(result);
		assert.match(text, /truncated: true/);
		assert.match(text, /1\|line0/);
		assert.match(text, /offset": 201/);
	});

	test('falls back to a truncated window when the file is too large to index', async () => {
		const huge = Array.from({ length: 400 }, (_, i) => `line${i}`).join('\n');
		const parseCalls = { count: 0 };
		const result = await invoke(createTool({
			text: huge,
			size: CORE_AGENT_INDEX_FILE_MAX_BYTES + 1,
			root: functionRoot(),
			parseCalls,
		}), { filePath: 'src/foo.ts' });
		assert.ok(!result.toolResultError);
		assert.match(getTextContent(result), /truncated: true/);
		assert.strictEqual(parseCalls.count, 0);
	});

	test('reads a source file when offset and limit are provided', async () => {
		const parseCalls = { count: 0 };
		const huge = Array.from({ length: 400 }, (_, i) => `line${i}`).join('\n');
		const result = await invoke(createTool({ text: huge, parseCalls, root: functionRoot() }), { filePath: 'src/foo.ts', offset: 2, limit: 2 });
		assert.ok(!result.toolResultError);
		assert.match(getTextContent(result), /2\|line1/);
		assert.match(getTextContent(result), /3\|line2/);
		assert.doesNotMatch(getTextContent(result), /fns:/);
		assert.strictEqual(parseCalls.count, 0);
	});

	test('allows unscoped reads of non-indexable files', async () => {
		const parseCalls = { count: 0 };
		const result = await invoke(createTool({ text: '{"a":1}', parseCalls }), { filePath: 'package.json' });
		assert.ok(!result.toolResultError);
		assert.match(getTextContent(result), /\{"a":1\}/);
		assert.strictEqual(parseCalls.count, 0);
	});
});
