/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { VSBuffer } from '../../../../../../base/common/buffer.js';
import { CancellationToken } from '../../../../../../base/common/cancellation.js';
import { URI } from '../../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { FileOperationError, FileOperationResult, IFileService } from '../../../../../../platform/files/common/files.js';
import { ChatModeKind } from '../../../../chat/common/constants.js';
import { IChatResponsePart, ILanguageModelChatMetadata, ILanguageModelChatResponse } from '../../../../chat/common/languageModels.js';
import { IToolData, IToolImpl, IToolInvocation, IToolResult } from '../../../../chat/common/tools/languageModelToolsService.js';
import { MockLanguageModelToolsService } from '../../../../chat/test/common/tools/mockLanguageModelToolsService.js';
import { CoreAgentHarness } from '../../../common/harness/coreAgentHarness.js';
import { CORE_AGENT_PROMPT_DYNAMIC_BOUNDARY } from '../../../common/harness/prompts/coreAgentPromptShared.js';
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
			missingAgentsMdFileService(),
			{ error: () => { }, warn: () => { } } as any,
			{ getValue: () => undefined } as any,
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
			missingAgentsMdFileService(),
			{ error: () => { }, warn: () => { } } as any,
			{ getValue: () => undefined } as any,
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

	test('run shows tool-turn text as markdown instead of Working…', async () => {
		const toolsService = testDisposables.add(new HarnessToolsService());
		toolsService.registerTool(CoreAgentReadFileToolData, {
			invoke: async () => ({ content: [{ kind: 'text', value: 'file data' }] }),
		} as IToolImpl);

		let callCount = 0;
		/* eslint-disable local/code-no-any-casts */
		const harness = new CoreAgentHarness(
			{
				sendChatRequest: async () => {
					callCount++;
					if (callCount === 1) {
						return createMockResponse([
							{ type: 'text', value: 'Inspecting the harness next.' },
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
					getRequests: () => [{ id: 'req-1', modeInfo: { kind: ChatModeKind.Agent } }],
				}),
			} as any,
			{ getWorkspace: () => ({ folders: [] }) } as any,
			missingAgentsMdFileService(),
			{ error: () => { }, warn: () => { } } as any,
			{ getValue: () => undefined } as any,
		);
		/* eslint-enable local/code-no-any-casts */

		const progress: unknown[] = [];
		await harness.run({
			sessionResource: URI.parse('chat:/session'),
			requestId: 'req-1',
			agentId: 'core-agent.hello',
			message: 'read a.ts',
			variables: { variables: [] },
			/* eslint-disable-next-line local/code-no-any-casts */
			location: 0 as any,
		}, parts => { progress.push(...parts); }, [], CancellationToken.None, { maxIterations: 2 });

		const markdown = progress
			.filter(part => (part as { kind?: string }).kind === 'markdownContent')
			.map(part => (part as { content?: { value?: string } }).content?.value ?? '')
			.join('');
		assert.match(markdown, /Inspecting the harness next/);
		assert.ok(!progress.some(part => {
			const p = part as { kind?: string; content?: { value?: string } };
			return p.kind === 'progressMessage' && /Working/.test(p.content?.value ?? '');
		}));
	});

	test('run forwards native thinking parts to chat progress', async () => {
		const toolsService = testDisposables.add(new HarnessToolsService());
		toolsService.registerTool(CoreAgentReadFileToolData, {
			invoke: async () => ({ content: [{ kind: 'text', value: 'file data' }] }),
		} as IToolImpl);

		let callCount = 0;
		/* eslint-disable local/code-no-any-casts */
		const harness = new CoreAgentHarness(
			{
				sendChatRequest: async () => {
					callCount++;
					if (callCount === 1) {
						return createMockResponse([
							{ type: 'thinking', value: 'Need the file contents.' },
							{ type: 'text', value: 'Reading a.ts.' },
							{ type: 'tool_use', name: 'read_file', toolCallId: 'call_1', parameters: { filePath: 'a.ts' } },
						]);
					}
					return createMockResponse([{ type: 'text', value: 'Done.' }]);
				},
				lookupLanguageModel: () => ({ capabilities: { toolCalling: true } }) as ILanguageModelChatMetadata,
			} as any,
			toolsService,
			{
				getSession: () => ({
					getRequests: () => [{ id: 'req-1', modeInfo: { kind: ChatModeKind.Agent } }],
				}),
			} as any,
			{ getWorkspace: () => ({ folders: [] }) } as any,
			missingAgentsMdFileService(),
			{ error: () => { }, warn: () => { } } as any,
			{ getValue: () => undefined } as any,
		);
		/* eslint-enable local/code-no-any-casts */

		const progress: unknown[] = [];
		await harness.run({
			sessionResource: URI.parse('chat:/session'),
			requestId: 'req-1',
			agentId: 'core-agent.hello',
			message: 'read a.ts',
			variables: { variables: [] },
			/* eslint-disable-next-line local/code-no-any-casts */
			location: 0 as any,
		}, parts => { progress.push(...parts); }, [], CancellationToken.None, { maxIterations: 2 });

		const thinking = progress.filter(part => (part as { kind?: string }).kind === 'thinking') as { value?: string | string[]; id?: string }[];
		assert.ok(thinking.some(part => part.value === 'Need the file contents.'));
		assert.ok(thinking[0]?.id);
		assert.ok(thinking.some(part => part.value === ''));
		assert.match(progress.filter(part => (part as { kind?: string }).kind === 'markdownContent').map(part => (part as { content?: { value?: string } }).content?.value ?? '').join(''), /Reading a\.ts/);
	});

	test('run caps visible tool-turn markdown at 80 words', async () => {
		const toolsService = testDisposables.add(new HarnessToolsService());
		toolsService.registerTool(CoreAgentReadFileToolData, {
			invoke: async () => ({ content: [{ kind: 'text', value: 'file data' }] }),
		} as IToolImpl);

		const longStatus = Array.from({ length: 100 }, (_, i) => `word${i}`).join(' ');
		let callCount = 0;
		/* eslint-disable local/code-no-any-casts */
		const harness = new CoreAgentHarness(
			{
				sendChatRequest: async () => {
					callCount++;
					if (callCount === 1) {
						return createMockResponse([
							{ type: 'text', value: longStatus },
							{ type: 'tool_use', name: 'read_file', toolCallId: 'call_1', parameters: { filePath: 'a.ts' } },
						]);
					}
					return createMockResponse([{ type: 'text', value: 'Done.' }]);
				},
				lookupLanguageModel: () => ({ capabilities: { toolCalling: true } }) as ILanguageModelChatMetadata,
			} as any,
			toolsService,
			{
				getSession: () => ({
					getRequests: () => [{ id: 'req-1', modeInfo: { kind: ChatModeKind.Agent } }],
				}),
			} as any,
			{ getWorkspace: () => ({ folders: [] }) } as any,
			missingAgentsMdFileService(),
			{ error: () => { }, warn: () => { } } as any,
			{ getValue: () => undefined } as any,
		);
		/* eslint-enable local/code-no-any-casts */

		const progress: unknown[] = [];
		await harness.run({
			sessionResource: URI.parse('chat:/session'),
			requestId: 'req-1',
			agentId: 'core-agent.hello',
			message: 'read a.ts',
			variables: { variables: [] },
			/* eslint-disable-next-line local/code-no-any-casts */
			location: 0 as any,
		}, parts => { progress.push(...parts); }, [], CancellationToken.None, { maxIterations: 2 });

		const visible = progress
			.filter(part => (part as { kind?: string }).kind === 'markdownContent')
			.map(part => (part as { content?: { value?: string } }).content?.value ?? '')
			.join('');
		assert.ok(visible.includes('word0'));
		assert.ok(!visible.includes('word99'));
		assert.ok((visible.match(/\bword\d+\b/g) ?? []).length <= 80);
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
			missingAgentsMdFileService(),
			{ error: () => { }, warn: () => { } } as any,
			{ getValue: () => undefined } as any,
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

		assert.strictEqual(callCount, 4);
	});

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
				readFile: async (uri: URI) => {
					if (uri.path.endsWith('/AGENTS.md')) {
						return { value: VSBuffer.fromString('Use the launch skill.') };
					}
					throw new FileOperationError('not found', FileOperationResult.FILE_NOT_FOUND);
				},
				resolve: async () => {
					throw new FileOperationError('not found', FileOperationResult.FILE_NOT_FOUND);
				},
			} as unknown as IFileService,
			{ error: () => { }, warn: () => { } } as any,
			{ getValue: () => undefined } as any,
		);
		/* eslint-enable local/code-no-any-casts */

		await harness.run({
			sessionResource: URI.parse('chat:/session'),
			requestId: 'req-1',
			agentId: 'core-agent.hello',
			message: 'hello',
			variables: { variables: [] },
			/* eslint-disable-next-line local/code-no-any-casts */
			location: 0 as any,
		}, () => { }, [], CancellationToken.None);

		assert.match(systemPrompt, /# Workspace agent instructions \(AGENTS\.md\)/);
		assert.match(systemPrompt, /Use the launch skill\./);
		const boundary = systemPrompt.indexOf(CORE_AGENT_PROMPT_DYNAMIC_BOUNDARY);
		assert.ok(systemPrompt.indexOf('Use the launch skill.') > boundary);
	});

	test('run appends a workspace skills index to the system prompt', async () => {
		let systemPrompt = '';
		const ws = URI.file('/ws');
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
					folders: [{ name: 'vscode', uri: ws }],
				}),
			} as any,
			{
				readFile: async (uri: URI) => {
					if (uri.path.endsWith('/launch/SKILL.md')) {
						return { value: VSBuffer.fromString('---\nname: launch\ndescription: Boot the app.\n---\n# body\n') };
					}
					throw new FileOperationError('not found', FileOperationResult.FILE_NOT_FOUND);
				},
				resolve: async (uri: URI) => {
					const path = uri.path;
					const dir = (resource: URI, children: string[], childIsDir: boolean) => ({
						resource,
						name: resource.path.split('/').pop() ?? '',
						isFile: false,
						isDirectory: true,
						isSymbolicLink: false,
						children: children.map(name => ({
							resource: URI.joinPath(resource, name),
							name,
							isFile: !childIsDir,
							isDirectory: childIsDir,
							isSymbolicLink: false,
							children: undefined,
						})),
					});
					if (path === '/ws/.agents/skills') {
						return dir(uri, ['launch'], true);
					}
					if (path === '/ws/.agents/skills/launch/SKILL.md') {
						return { resource: uri, name: 'SKILL.md', isFile: true, isDirectory: false, isSymbolicLink: false, children: undefined };
					}
					throw new FileOperationError('not found', FileOperationResult.FILE_NOT_FOUND);
				},
			} as unknown as IFileService,
			{ error: () => { }, warn: () => { } } as any,
			{ getValue: () => undefined } as any,
		);
		/* eslint-enable local/code-no-any-casts */

		await harness.run({
			sessionResource: URI.parse('chat:/session'),
			requestId: 'req-1',
			agentId: 'core-agent.hello',
			message: 'hello',
			variables: { variables: [] },
			/* eslint-disable-next-line local/code-no-any-casts */
			location: 0 as any,
		}, () => { }, [], CancellationToken.None);

		assert.match(systemPrompt, /# Workspace skills \(index\)/);
		assert.match(systemPrompt, /launch: Boot the app\./);
		assert.match(systemPrompt, /`\.agents\/skills\/launch\/SKILL\.md`/);
		const boundary = systemPrompt.indexOf(CORE_AGENT_PROMPT_DYNAMIC_BOUNDARY);
		assert.ok(systemPrompt.indexOf('# Workspace skills (index)') > boundary);
		assert.doesNotMatch(systemPrompt, /# body/);
	});
});

function missingAgentsMdFileService(): IFileService {
	return {
		readFile: async () => {
			throw new FileOperationError('not found', FileOperationResult.FILE_NOT_FOUND);
		},
		resolve: async () => {
			throw new FileOperationError('not found', FileOperationResult.FILE_NOT_FOUND);
		},
	} as unknown as IFileService;
}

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
