import assert from 'assert';
import { CancellationToken } from '../../../../../../base/common/cancellation.js';
import { URI } from '../../../../../../base/common/uri.js';
import { VSBuffer } from '../../../../../../base/common/buffer.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { FileOperationError, FileOperationResult, IFileService, IFileStat } from '../../../../../../platform/files/common/files.js';
import { IWorkspaceContextService, IWorkspaceFolder } from '../../../../../../platform/workspace/common/workspace.js';
import { IToolInvocation, IToolResultTextPart } from '../../../../chat/common/tools/languageModelToolsService.js';
import { CORE_AGENT_APPLY_PATCH_TOOL_ID } from '../../../common/coreAgentConstants.js';
import { CoreAgentApplyPatchTool, parseApplyPatchHunks } from '../../../common/tools/applyPatchTool.js';
import { parseSubagentParams } from '../../../common/tools/runSubagentTool.js';

function getTextContent(result: { content: readonly { kind: string; value?: unknown }[] }): string {
	const part = result.content.find((p): p is IToolResultTextPart => p.kind === 'text');
	return part?.value ?? '';
}

suite('CoreAgent applyPatch and subagent', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('parseApplyPatchHunks requires filePath and hunks', () => {
		const parsed = parseApplyPatchHunks({ filePath: 'a.ts', hunks: [{ oldString: 'x', newString: 'y' }] });
		assert.strictEqual(parsed.ok, true);
		assert.strictEqual(parseApplyPatchHunks({}).ok, false);
	});

	test('creates a file from an empty oldString hunk', async () => {
		const written: { uri?: URI; text?: string } = {};
		const folderUri = URI.file('/workspace');
		const tool = new CoreAgentApplyPatchTool({
			readFile: async () => {
				throw new FileOperationError('missing', FileOperationResult.FILE_NOT_FOUND);
			},
			writeFile: async (uri: URI, buffer: VSBuffer) => {
				written.uri = uri;
				written.text = buffer.toString();
				return { resource: uri } as IFileStat;
			},
		} as unknown as IFileService, {
			getWorkspace: () => ({ folders: [{ uri: folderUri, name: 'workspace' } as IWorkspaceFolder] }),
		} as IWorkspaceContextService);

		const result = await tool.invoke({
			callId: '1',
			toolId: CORE_AGENT_APPLY_PATCH_TOOL_ID,
			parameters: { filePath: 'a.ts', hunks: [{ oldString: '', newString: 'export const x = 1;\n' }] },
		} as unknown as IToolInvocation, async () => 0, { report: () => { } }, CancellationToken.None);
		assert.ok(!result.toolResultError);
		assert.match(getTextContent(result), /Created/);
		assert.match(getTextContent(result), /1\|export const x = 1;/);
		assert.match(getTextContent(result), /Do not re-read this file/);
		assert.strictEqual(written.text, 'export const x = 1;\n');
	});

	test('subagent writes are rejected by default', () => {
		const parsed = parseSubagentParams({ prompt: 'explore auth', description: 'auth', readOnly: false });
		assert.strictEqual(parsed.ok, false);
	});

	test('subagent params cap maxTurns', () => {
		const parsed = parseSubagentParams({ prompt: 'explore', description: 'x', maxTurns: 99 });
		assert.ok(parsed.ok);
		if (parsed.ok) {
			assert.ok(parsed.input.maxTurns <= 16);
			assert.strictEqual(parsed.input.readOnly, true);
		}
	});
});
