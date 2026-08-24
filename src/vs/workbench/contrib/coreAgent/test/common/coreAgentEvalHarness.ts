import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { URI } from '../../../../../base/common/uri.js';
import { FileOperationError, FileOperationResult, IFileService } from '../../../../../platform/files/common/files.js';
import { ChatAgentLocation, ChatModeKind } from '../../../chat/common/constants.js';
import { IChatResponsePart, ILanguageModelChatMetadata, ILanguageModelChatResponse } from '../../../chat/common/languageModels.js';
import { IChatAgentHistoryEntry, IChatAgentRequest } from '../../../chat/common/participants/chatAgents.js';
import { IChatProgress } from '../../../chat/common/chatService/chatService.js';
import { IToolData, IToolImpl, IToolInvocation, IToolResult } from '../../../chat/common/tools/languageModelToolsService.js';
import { AskQuestionsToolData, AskQuestionsToolId } from '../../../chat/common/tools/builtinTools/askQuestionsTool.js';
import { MockLanguageModelToolsService } from '../../../chat/test/common/tools/mockLanguageModelToolsService.js';
import { CoreAgentHarness } from '../../common/harness/coreAgentHarness.js';
import { ICoreAgentHarnessRunOptions, ICoreAgentHarnessStructuredOutcome } from '../../common/harness/coreAgentHarnessTypes.js';
import { CoreAgentReadFileToolData } from '../../common/tools/readFileTool.js';
import { CoreAgentGrepSearchToolData } from '../../common/tools/grepSearchTool.js';
import { CoreAgentReplaceStringToolData } from '../../common/tools/replaceStringTool.js';
import { CoreAgentListDirToolData } from '../../common/tools/listDirTool.js';
import { CoreAgentRunShellToolData } from '../../common/tools/runShellTool.js';

export type ScriptedModelTurn = readonly IChatResponsePart[];

export class ScriptedEvalToolsService extends MockLanguageModelToolsService {
	private readonly _tools = new Map<string, IToolImpl>();
	private readonly _toolData: IToolData[] = [];
	private readonly _invocations: IToolInvocation[] = [];

	get invocations(): readonly IToolInvocation[] {
		return this._invocations;
	}

	registerEvalTool(toolData: IToolData, tool: IToolImpl): void {
		this._tools.set(toolData.id, tool);
		this._toolData.push(toolData);
		this.addRegisteredToolId(toolData.id);
		super.registerTool(toolData, tool);
	}

	override getTools(_model?: ILanguageModelChatMetadata): Iterable<IToolData> {
		return this._toolData;
	}

	override async invokeTool(dto: IToolInvocation): Promise<IToolResult> {
		this._invocations.push(dto);
		const tool = this._tools.get(dto.toolId);
		if (!tool) {
			throw new Error(`Unknown tool: ${dto.toolId}`);
		}
		return tool.invoke(dto, async () => 0, { report: () => { } }, CancellationToken.None);
	}
}

export function createScriptedResponse(parts: ScriptedModelTurn): ILanguageModelChatResponse {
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

export function missingAgentsMdFileService(): IFileService {
	/* eslint-disable local/code-no-dangerous-type-assertions */
	return {
		readFile: async () => {
			throw new FileOperationError('not found', FileOperationResult.FILE_NOT_FOUND);
		},
		resolve: async () => {
			throw new FileOperationError('not found', FileOperationResult.FILE_NOT_FOUND);
		},
		stat: async () => {
			throw new FileOperationError('not found', FileOperationResult.FILE_NOT_FOUND);
		},
	} as unknown as IFileService;
	/* eslint-enable local/code-no-dangerous-type-assertions */
}

export function createEvalRequest(overrides: Partial<IChatAgentRequest> = {}): IChatAgentRequest {
	return {
		sessionResource: URI.parse('chat:/session'),
		requestId: 'req-1',
		agentId: 'core-agent.hello',
		message: 'hello',
		variables: { variables: [] },
		location: ChatAgentLocation.Chat,
		...overrides,
	};
}

export interface IEvalHarnessRun {
	readonly outcome: ICoreAgentHarnessStructuredOutcome | undefined;
	readonly progress: IChatProgress[];
	readonly modelTurns: number;
	readonly tools: ScriptedEvalToolsService;
	readonly result: Awaited<ReturnType<CoreAgentHarness['run']>>;
}

export async function runScriptedEval(options: {
	turns: readonly ScriptedModelTurn[];
	message?: string;
	history?: IChatAgentHistoryEntry[];
	token?: CancellationToken;
	harnessOptions?: ICoreAgentHarnessRunOptions;
	registerTools?: (tools: ScriptedEvalToolsService) => void;
	computeTokenLength?: (text: string) => number | Promise<number>;
	fileService?: IFileService;
}): Promise<IEvalHarnessRun> {
	const tools = new ScriptedEvalToolsService();
	try {
		if (options.registerTools) {
			options.registerTools(tools);
		} else {
			const readFileTool: IToolImpl = {
				invoke: async () => ({ content: [{ kind: 'text', value: 'file data' }] }),
			};
			tools.registerEvalTool(CoreAgentReadFileToolData, readFileTool);
		}
		if (![...tools.getTools()].some(tool => tool.id === AskQuestionsToolId)) {
			tools.registerEvalTool(AskQuestionsToolData, {
				invoke: async () => ({
					content: [{
						kind: 'text',
						value: JSON.stringify({ answers: { Stuck: { selected: ['Continue'], freeText: null, skipped: false } } }),
					}],
				}),
			});
		}

		let modelTurns = 0;
		const languageModels = {
			sendChatRequest: async () => {
				const turn = options.turns[modelTurns] ?? [{ type: 'text', value: 'Done.' }];
				modelTurns++;
				return createScriptedResponse(turn);
			},
			/* eslint-disable-next-line local/code-no-dangerous-type-assertions */
			lookupLanguageModel: () => ({ capabilities: { toolCalling: true } }) as ILanguageModelChatMetadata,
			computeTokenLength: async (_id: string, message: string | { content?: unknown }) => {
				if (options.computeTokenLength) {
					const text = typeof message === 'string' ? message : JSON.stringify(message);
					return options.computeTokenLength(text);
				}
				const text = typeof message === 'string' ? message : JSON.stringify(message);
				return Math.ceil(text.length / 4);
			},
		};

		/* eslint-disable local/code-no-any-casts, @typescript-eslint/no-explicit-any */
		const harness = new CoreAgentHarness(
			languageModels as any,
			tools,
			{
				getSession: () => ({
					getRequests: () => [{
						id: 'req-1',
						modeInfo: { kind: ChatModeKind.Agent },
					}],
				}),
			} as any,
			{ getWorkspace: () => ({ folders: [{ name: 'ws', uri: URI.file('/ws') }] }) } as any,
			options.fileService ?? missingAgentsMdFileService(),
			{ error: () => { }, warn: () => { }, info: () => { } } as any,
			{ getValue: () => undefined } as any,
		);
		/* eslint-enable local/code-no-any-casts, @typescript-eslint/no-explicit-any */

		const progress: IChatProgress[] = [];
		const result = await harness.run(
			createEvalRequest({ message: options.message ?? 'hello' }),
			parts => { progress.push(...parts); },
			options.history ?? [],
			options.token ?? CancellationToken.None,
			{ collectStructuredOutcome: true, ...options.harnessOptions },
		);

		return {
			outcome: result.structuredOutcome,
			progress,
			modelTurns,
			tools,
			result,
		};
	} finally {
		tools.dispose();
	}
}

export const CoreAgentEvalToolCatalog = {
	readFile: CoreAgentReadFileToolData,
	grep: CoreAgentGrepSearchToolData,
	replaceString: CoreAgentReplaceStringToolData,
	listDir: CoreAgentListDirToolData,
	runShell: CoreAgentRunShellToolData,
};
