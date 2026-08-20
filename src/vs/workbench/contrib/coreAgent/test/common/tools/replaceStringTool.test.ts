import assert from 'assert';
import { CancellationToken } from '../../../../../../base/common/cancellation.js';
import { URI } from '../../../../../../base/common/uri.js';
import { VSBuffer } from '../../../../../../base/common/buffer.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { IFileService, IFileStat } from '../../../../../../platform/files/common/files.js';
import { IWorkspaceContextService, IWorkspaceFolder } from '../../../../../../platform/workspace/common/workspace.js';
import { IToolInvocation, IToolResultTextPart } from '../../../../chat/common/tools/languageModelToolsService.js';
import { CORE_AGENT_REPLACE_STRING_TOOL_ID } from '../../../common/coreAgentConstants.js';
import { CoreAgentReplaceStringTool } from '../../../common/tools/replaceStringTool.js';

function getTextContent(result: { content: readonly { kind: string; value?: unknown }[] }): string {
	const part = result.content.find((p): p is IToolResultTextPart => p.kind === 'text');
	return part?.value ?? '';
}

suite('CoreAgent replaceStringTool', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	function createTool(text: string, written: { text?: string } = {}) {
		const folderUri = URI.file('/workspace');
		return new CoreAgentReplaceStringTool({
			readFile: async () => ({ value: VSBuffer.fromString(text) }),
			writeFile: async (_uri: URI, buffer: VSBuffer) => {
				written.text = buffer.toString();
				return { resource: _uri } as IFileStat;
			},
		} as unknown as IFileService, {
			getWorkspace: () => ({ folders: [{ uri: folderUri, name: 'workspace' } as IWorkspaceFolder] }),
		} as IWorkspaceContextService);
	}

	function invoke(tool: CoreAgentReplaceStringTool, parameters: unknown) {
		return tool.invoke(
			{ callId: '1', toolId: CORE_AGENT_REPLACE_STRING_TOOL_ID, parameters } as IToolInvocation,
			async () => 0,
			{ report: () => { } },
			CancellationToken.None,
		);
	}

	test('success returns a numbered snippet of the new region', async () => {
		const written: { text?: string } = {};
		const result = await invoke(createTool('function foo() {\n\tconst y = 2;\n}\n', written), {
			filePath: 'a.ts',
			oldString: '\tconst y = 2;',
			newString: '\tconst y = 3;',
		});
		assert.ok(!result.toolResultError);
		const text = getTextContent(result);
		assert.match(text, /Updated/);
		assert.match(text, /Do not re-read this file/);
		assert.match(text, /2\|\tconst y = 3;/);
		assert.strictEqual(written.text, 'function foo() {\n\tconst y = 3;\n}\n');
	});

	test('not-found returns nearby lines instead of only an error', async () => {
		const result = await invoke(createTool('function foo() {\n\tconst y = 2;\n}\n'), {
			filePath: 'a.ts',
			oldString: '\tconst y = 2;\n\tmissing();',
			newString: '\tconst y = 3;',
		});
		assert.ok(result.toolResultError);
		const text = getTextContent(result);
		assert.match(text, /Could not find/);
		assert.match(text, /Closest lines containing "const y = 2;"/);
		assert.match(text, /2\|\tconst y = 2;/);
		assert.match(text, /Do not re-read the whole file/);
	});

	test('multiple matches return a snippet per occurrence', async () => {
		const result = await invoke(createTool('foo\nbar\nfoo\n'), {
			filePath: 'a.ts',
			oldString: 'foo',
			newString: 'baz',
		});
		assert.ok(result.toolResultError);
		const text = getTextContent(result);
		assert.match(text, /Found 2 matches/);
		assert.match(text, /Match 1 at line 1/);
		assert.match(text, /Match 2 at line 3/);
	});
});
