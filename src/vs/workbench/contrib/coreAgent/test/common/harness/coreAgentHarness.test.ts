/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CancellationToken } from '../../../../../../base/common/cancellation.js';
import { URI } from '../../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { ChatModeKind } from '../../../../chat/common/constants.js';
import { IChatResponsePart, ILanguageModelChatMetadata, ILanguageModelChatResponse } from '../../../../chat/common/languageModels.js';
import { IToolData, IToolImpl, IToolInvocation, IToolResult } from '../../../../chat/common/tools/languageModelToolsService.js';
import { MockLanguageModelToolsService } from '../../../../chat/test/common/tools/mockLanguageModelToolsService.js';
import { CoreAgentHarness } from '../../../common/harness/coreAgentHarness.js';
import { CoreAgentGrepSearchToolData, parseGrepSearchParams } from '../../../common/tools/grepSearchTool.js';
import { CoreAgentReadFileToolData } from '../../../common/tools/readFileTool.js';

class HarnessToolsService extends MockLanguageModelToolsService {
	private readonly _tools = new Map<string, IToolImpl>();

	override registerTool(toolData: IToolData, tool: IToolImpl) {
		this._tools.set(toolData.id, tool);
		this.addRegisteredToolId(toolData.id);
		return super.registerTool(toolData, tool);
	}

	override getTools(_model?: ILanguageModelChatMetadata): Iterable<IToolData> {
		return [CoreAgentReadFileToolData];
	}

	override async invokeTool(dto: IToolInvocation): Promise<IToolResult> {
		const tool = this._tools.get(dto.toolId);
		if (!tool) {
			throw new Error(`Unknown tool: ${dto.toolId}`);
		}
		return tool.invoke(dto, async () => 0, { report: () => { } }, CancellationToken.None);
	}
}

class GrepHarnessToolsService extends MockLanguageModelToolsService {
	override getTools(_model?: ILanguageModelChatMetadata): Iterable<IToolData> {
		return [CoreAgentGrepSearchToolData];
	}

	override async invokeTool(dto: IToolInvocation): Promise<IToolResult> {
		const parsed = parseGrepSearchParams(dto.parameters);
		if (!parsed.ok) {
			return { content: [{ kind: 'text', value: parsed.error }], toolResultError: parsed.error };
		}
		return { content: [{ kind: 'text', value: 'ok' }] };
	}
}

suite('CoreAgentHarness', () => {
	const testDisposables = ensureNoDisposablesAreLeakedInTestSuite();

	test('run completes after model returns final text', async () => {
		/* eslint-disable local/code-no-any-casts */
		const harness = new CoreAgentHarness(
			{
				sendChatRequest: async () => createMockResponse([{ type: 'text', value: 'Done.' }]),
				lookupLanguageModel: () => ({ capabilities: { toolCalling: true } }) as ILanguageModelChatMetadata,
			} as any,
			testDisposables.add(new MockLanguageModelToolsService()),
			{
				getSession: () => ({
					getRequests: () => [{
						id: 'req-1',
						modeInfo: { kind: ChatModeKind.Agent },
					}],
				}),
			} as any,
			{ getWorkspace: () => ({ folders: [] }) } as any,
			{ error: () => { }, warn: () => { } } as any,
		);
		/* eslint-enable local/code-no-any-casts */

		const progress: unknown[] = [];
		const result = await harness.run({
			sessionResource: URI.parse('chat:/session'),
			requestId: 'req-1',
			agentId: 'core-agent.hello',
			message: 'hello',
			variables: { variables: [] },
			/* eslint-disable-next-line local/code-no-any-casts */
			location: 0 as any,
		}, (parts) => { progress.push(...parts); }, [], CancellationToken.None);

		assert.deepStrictEqual(result, {});
		assert.ok(progress.some(part => (part as { kind?: string }).kind === 'markdownContent'));
	});

	test('run invokes tool when model requests tool call', async () => {
		let toolInvoked = false;
		const toolsService = testDisposables.add(new HarnessToolsService());
		toolsService.registerTool(CoreAgentReadFileToolData, {
			invoke: async () => {
				toolInvoked = true;
				return { content: [{ kind: 'text', value: 'file data' }] };
			},
		} as IToolImpl);

		let callCount = 0;
		/* eslint-disable local/code-no-any-casts */
		const harness = new CoreAgentHarness(
			{
				sendChatRequest: async () => {
					callCount++;
					if (callCount === 1) {
						return createMockResponse([
							{ type: 'text', value: 'Reading' },
							{ type: 'tool_use', name: 'read_file', toolCallId: 'call_1', parameters: { filePath: 'a.ts' } },
						]);
					}
					return createMockResponse([{ type: 'text', value: 'Finished.' }]);
				},
				lookupLanguageModel: () => ({ capabilities: { toolCalling: true } }) as ILanguageModelChatMetadata,
			} as any,
			toolsService,
			{
				getSession: () => ({
					getRequests: () => [{
						id: 'req-1',
						modeInfo: { kind: ChatModeKind.Agent },
					}],
				}),
			} as any,
			{ getWorkspace: () => ({ folders: [] }) } as any,
			{ error: () => { }, warn: () => { } } as any,
		);
		/* eslint-enable local/code-no-any-casts */

		await harness.run({
			sessionResource: URI.parse('chat:/session'),
			requestId: 'req-1',
			agentId: 'core-agent.hello',
			message: 'read a.ts',
			variables: { variables: [] },
			/* eslint-disable-next-line local/code-no-any-casts */
			location: 0 as any,
		}, () => { }, [], CancellationToken.None, { maxIterations: 2 });

		assert.strictEqual(toolInvoked, true);
		assert.strictEqual(callCount, 2);
	});

	test('run stops after repeated identical tool failures', async () => {
		const toolsService = testDisposables.add(new GrepHarnessToolsService());

		let callCount = 0;
		/* eslint-disable local/code-no-any-casts */
		const harness = new CoreAgentHarness(
			{
				sendChatRequest: async () => {
					callCount++;
					return createMockResponse([
						{ type: 'tool_use', name: 'grep_search', toolCallId: `call_${callCount}`, parameters: {} },
					]);
				},
				lookupLanguageModel: () => ({ capabilities: { toolCalling: true } }) as ILanguageModelChatMetadata,
			} as any,
			toolsService,
			{
				getSession: () => ({
					getRequests: () => [{
						id: 'req-1',
						modeInfo: { kind: ChatModeKind.Agent },
					}],
				}),
			} as any,
			{ getWorkspace: () => ({ folders: [] }) } as any,
			{ error: () => { }, warn: () => { } } as any,
		);
		/* eslint-enable local/code-no-any-casts */

		await harness.run({
			sessionResource: URI.parse('chat:/session'),
			requestId: 'req-1',
			agentId: 'core-agent.hello',
			message: 'find hiking',
			variables: { variables: [] },
			/* eslint-disable-next-line local/code-no-any-casts */
			location: 0 as any,
		}, () => { }, [], CancellationToken.None, { maxIterations: 10, maxRepeatedToolFailures: 3 });

		assert.strictEqual(callCount, 3);
	});
});

function createMockResponse(parts: IChatResponsePart[]): ILanguageModelChatResponse {
	async function* stream() {
		for (const part of parts) {
			yield part;
		}
	}
	return {
		stream: stream(),
		result: Promise.resolve(undefined),
	};
}
