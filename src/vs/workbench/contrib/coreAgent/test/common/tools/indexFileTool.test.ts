import assert from 'assert';
import { CancellationToken } from '../../../../../../base/common/cancellation.js';
import { URI } from '../../../../../../base/common/uri.js';
import { VSBuffer } from '../../../../../../base/common/buffer.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { IFileService, IFileStat } from '../../../../../../platform/files/common/files.js';
import { IWorkspaceContextService, IWorkspaceFolder } from '../../../../../../platform/workspace/common/workspace.js';
import { IToolInvocation, IToolResultTextPart } from '../../../../chat/common/tools/languageModelToolsService.js';
import { CORE_AGENT_INDEX_FILE_MAX_BYTES, CORE_AGENT_INDEX_FILE_TOOL_ID } from '../../../common/coreAgentConstants.js';
import { CoreAgentIndexFileTool, CoreAgentIndexFileToolData } from '../../../common/tools/indexFileTool.js';
import { IIndexSyntaxNode } from '../../../common/codeIndex/indexSyntaxNode.js';
import { ITreeSitterLibraryService } from '../../../../../../editor/common/services/treeSitter/treeSitterLibraryService.js';
import { FakeIndexNode, ident } from '../codeIndex/fakeIndexNode.js';

function getTextContent(result: { content: readonly { kind: string; value?: unknown }[] }): string {
	const part = result.content.find((p): p is IToolResultTextPart => p.kind === 'text');
	return part?.value ?? '';
}

suite('CoreAgent indexFileTool', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('tool data is visible in chat with collapsible input/output', () => {
		assert.strictEqual(CoreAgentIndexFileToolData.alwaysDisplayInputOutput, true);
		assert.strictEqual(CoreAgentIndexFileToolData.toolReferenceName, 'index');
		assert.strictEqual(CoreAgentIndexFileToolData.id, CORE_AGENT_INDEX_FILE_TOOL_ID);
	});

	function createTool(opts: {
		isDirectory?: boolean;
		size?: number;
		text?: string;
		statError?: Error;
		root?: IIndexSyntaxNode;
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
					size: opts.size ?? 100,
				} as IFileStat;
			},
			async readFile() {
				return { value: VSBuffer.fromString(opts.text ?? '') };
			},
		} as unknown as IFileService;
		const parser = {
			async parse(): Promise<IIndexSyntaxNode | undefined> {
				return opts.root;
			},
		};
		return new CoreAgentIndexFileTool(parser, fileService as unknown as IFileService, workspaceService, {} as ITreeSitterLibraryService);
	}

	function invoke(tool: CoreAgentIndexFileTool, parameters: unknown) {
		return tool.invoke(
			{ callId: '1', toolId: CORE_AGENT_INDEX_FILE_TOOL_ID, parameters } as IToolInvocation,
			async () => 0,
			{ report: () => { } },
			CancellationToken.None,
		);
	}

	test('returns validation error for missing filePath', async () => {
		const result = await invoke(createTool(), {});
		assert.ok(result.toolResultError);
		assert.match(getTextContent(result), /filePath/);
	});

	test('rejects directories', async () => {
		const result = await invoke(createTool({ isDirectory: true }), { filePath: 'src' });
		assert.ok(result.toolResultError);
		assert.match(getTextContent(result), /directory/i);
		assert.match(getTextContent(result), /list_dir/);
	});

	test('rejects unsupported extensions', async () => {
		const result = await invoke(createTool(), { filePath: 'src/foo.json' });
		assert.ok(result.toolResultError);
		assert.match(getTextContent(result), /Unsupported file type/);
		assert.match(getTextContent(result), /read_file/);
	});

	test('rejects oversized files', async () => {
		const result = await invoke(createTool({ size: CORE_AGENT_INDEX_FILE_MAX_BYTES + 1 }), { filePath: 'src/foo.ts' });
		assert.ok(result.toolResultError);
		assert.match(getTextContent(result), /too large/i);
		assert.match(getTextContent(result), /read_file/);
	});

	test('returns skeleton from parsed tree', async () => {
		const root = new FakeIndexNode('program', '', 1, 5);
		const fn = new FakeIndexNode('function_declaration', 'function main() {}', 1, 3);
		fn.add(ident('main', 1), 'name');
		fn.add(new FakeIndexNode('formal_parameters', '()', 1), 'parameters');
		root.add(fn);
		const result = await invoke(createTool({ root }), { filePath: 'src/foo.ts' });
		assert.ok(!result.toolResultError);
		assert.match(getTextContent(result), /fns:/);
		assert.match(getTextContent(result), /main\(\) \[1-3\]/);
	});

	test('accepts path alias', async () => {
		const root = new FakeIndexNode('program', '', 1, 2);
		const result = await invoke(createTool({ root }), { path: 'src/foo.ts' });
		assert.match(getTextContent(result), /No indexable structure/);
	});
});
