import assert from 'assert';
import { CancellationToken } from '../../../../../../base/common/cancellation.js';
import { URI } from '../../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { FileOperationError, FileOperationResult, IFileService } from '../../../../../../platform/files/common/files.js';
import { ChatModeKind } from '../../../../chat/common/constants.js';
import { ChatMessageRole, ILanguageModelChatMetadata } from '../../../../chat/common/languageModels.js';
import { IToolData, IToolImpl, IToolInvocation, IToolResult } from '../../../../chat/common/tools/languageModelToolsService.js';
import { MockLanguageModelToolsService } from '../../../../chat/test/common/tools/mockLanguageModelToolsService.js';
import { CoreAgentHarness } from '../../../common/harness/coreAgentHarness.js';
import {
	chatMessagesToAgento11y,
	conversationIdFromSessionResource,
	conversationTitleFromText,
	parseAgento11yEnv,
	registerCoreAgentAgento11yRuntime,
	type ICoreAgentAgento11yGeneration,
	type ICoreAgentAgento11yRuntime,
	type ICoreAgentAgento11ySession,
	type ICoreAgentAgento11yTool,
} from '../../../common/harness/coreAgentAgento11y.js';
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

suite('coreAgentAgento11y', () => {
	const testDisposables = ensureNoDisposablesAreLeakedInTestSuite();

	setup(() => {
		registerCoreAgentAgento11yRuntime(undefined);
	});

	teardown(() => {
		registerCoreAgentAgento11yRuntime(undefined);
	});

	test('parseAgento11yEnv is undefined when ingest credentials are missing', () => {
		assert.strictEqual(parseAgento11yEnv({
			AGENTO11Y_ENDPOINT: 'https://agento11y-prod-us-central-0.grafana.net',
			AGENTO11Y_AUTH_TENANT_ID: '149129',
		}), undefined);
	});

	test('parseAgento11yEnv reads Cloud ingest + OTLP vars', () => {
		const env = parseAgento11yEnv({
			AGENTO11Y_ENDPOINT: 'https://agento11y-prod-us-central-0.grafana.net',
			AGENTO11Y_PROTOCOL: 'http',
			AGENTO11Y_AUTH_MODE: 'basic',
			AGENTO11Y_AUTH_TENANT_ID: '149129',
			AGENTO11Y_AUTH_TOKEN: 'glc_test',
			OTEL_EXPORTER_OTLP_ENDPOINT: 'https://otlp-gateway-prod-us-central-0.grafana.net/otlp',
			OTEL_EXPORTER_OTLP_HEADERS: 'Authorization=Basic abc',
		});
		assert.ok(env);
		assert.strictEqual(env.endpoint, 'https://agento11y-prod-us-central-0.grafana.net');
		assert.strictEqual(env.protocol, 'http');
		assert.strictEqual(env.authMode, 'basic');
		assert.strictEqual(env.tenantId, '149129');
		assert.strictEqual(env.token, 'glc_test');
		assert.strictEqual(env.otlpEndpoint, 'https://otlp-gateway-prod-us-central-0.grafana.net/otlp');
		assert.strictEqual(env.otlpHeaders, 'Authorization=Basic abc');
	});

	test('conversationIdFromSessionResource drops URI scheme and colon-slash', () => {
		assert.strictEqual(
			conversationIdFromSessionResource(URI.parse('vscode-chat-session://local/MDJkNDUxMTYtMmVmYy00MWUyLThjNjQtYzQ4ZjY2ZDI4ODBh')),
			'local-MDJkNDUxMTYtMmVmYy00MWUyLThjNjQtYzQ4ZjY2ZDI4ODBh',
		);
		assert.strictEqual(conversationIdFromSessionResource(URI.parse('chat:/session')), 'session');
	});

	test('conversationTitleFromText is short plain text', () => {
		assert.strictEqual(conversationTitleFromText('  hello\nworld  '), 'hello world');
		assert.strictEqual(conversationTitleFromText(''), 'chat');
	});

	test('chatMessagesToAgento11y folds system text into systemPrompt and keeps user/assistant/tool roles', () => {
		const converted = chatMessagesToAgento11y([
			{ role: ChatMessageRole.System, content: [{ type: 'text', value: 'You are Core Agent.' }] },
			{ role: ChatMessageRole.User, content: [{ type: 'text', value: 'hello' }] },
			{
				role: ChatMessageRole.Assistant,
				content: [
					{ type: 'text', value: 'Reading' },
					{ type: 'tool_use', name: 'read_file', toolCallId: 'call_1', parameters: { filePath: 'a.ts' } },
				],
			},
			{
				role: ChatMessageRole.User,
				content: [{ type: 'tool_result', toolCallId: 'call_1', value: [{ type: 'text', value: 'file data' }] }],
			},
		]);
		assert.strictEqual(converted.systemPrompt, 'You are Core Agent.');
		assert.strictEqual(converted.messages.length, 3);
		assert.strictEqual(converted.messages[0].role, 'user');
		assert.strictEqual(converted.messages[0].content, 'hello');
		assert.strictEqual(converted.messages[1].role, 'assistant');
		assert.ok(converted.messages[1].parts?.some(part => part.type === 'tool_call'));
		assert.strictEqual(converted.messages[2].role, 'tool');
	});

	test('harness records STREAM generations with parent ids across iterations', async () => {
		const generations: { id: string; parentGenerationIds?: string[] }[] = [];
		const tools: string[] = [];
		const steps: string[] = [];
		const runtime = new FakeRuntime(generations, tools, steps);
		registerCoreAgentAgento11yRuntime(runtime);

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
			message: 'hello',
			variables: { variables: [] },
			/* eslint-disable-next-line local/code-no-any-casts */
			location: 0 as any,
		}, () => { }, [], CancellationToken.None);

		assert.strictEqual(generations.length, 2);
		assert.strictEqual(generations[0].parentGenerationIds, undefined);
		assert.deepStrictEqual(generations[1].parentGenerationIds, [generations[0].id]);
		assert.ok(tools.includes('read_file'));
		assert.ok(steps.includes('iteration'));
		assert.ok(runtime.flushed);
	});
});

class FakeRuntime implements ICoreAgentAgento11yRuntime {
	flushed = false;

	constructor(
		private readonly generations: { id: string; parentGenerationIds?: string[] }[],
		private readonly tools: string[],
		private readonly steps: string[],
	) { }

	createSession(): ICoreAgentAgento11ySession {
		const runtime = this;
		let genCounter = 0;
		return {
			startGeneration: args => {
				const id = `gen_${++genCounter}`;
				runtime.generations.push({ id, parentGenerationIds: args.parentGenerationIds });
				const generation: ICoreAgentAgento11yGeneration = {
					id,
					noteFirstToken() { },
					complete() { },
				};
				return generation;
			},
			startTool: args => {
				runtime.tools.push(args.toolName);
				const tool: ICoreAgentAgento11yTool = {
					complete() { },
				};
				return tool;
			},
			endIteration: args => {
				runtime.steps.push(args.stepName);
			},
			flush: async () => {
				runtime.flushed = true;
			},
		};
	}
}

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

function createMockResponse(parts: { type: string; value?: string; name?: string; toolCallId?: string; parameters?: unknown }[]) {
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
