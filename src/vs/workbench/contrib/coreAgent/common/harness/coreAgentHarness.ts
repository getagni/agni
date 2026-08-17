/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { MarkdownString } from '../../../../../base/common/htmlContent.js';
import { localize } from '../../../../../nls.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { nullExtensionDescription } from '../../../../services/extensions/common/extensions.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { ChatMessageRole, IChatMessage, IChatResponsePart, IChatResponseToolUsePart, ILanguageModelsService } from '../../../chat/common/languageModels.js';
import { IChatProgress, IChatService } from '../../../chat/common/chatService/chatService.js';
import { IChatAgentHistoryEntry, IChatAgentRequest, IChatAgentResult } from '../../../chat/common/participants/chatAgents.js';
import { CountTokensCallback, ILanguageModelToolsService, IToolInvocation, IToolResult, IToolResultTextPart } from '../../../chat/common/tools/languageModelToolsService.js';
import { CORE_AGENT_VENDOR } from '../coreAgentConstants.js';
import { ICoreAgentLanguageModelRequestOptions, resolveToolIdFromOpenAiName, toOpenAiMessages, toOpenAiToolDefinitions } from '../openAiChatCompletions.js';
import {
	assistantMessageFromResponse,
	buildCoreAgentHistoryMessages,
	resolveCoreAgentTools,
	stringifyToolResultContent,
	toolResultToChatMessagePart,
} from './coreAgentToolSelector.js';
import {
	buildCoreAgentSystemPrompt,
	extractPlanContextFromHistory,
	isBuildFromPlanRequest,
	resolveCoreAgentHarnessMode,
} from './coreAgentPromptBuilder.js';
import { formatWorkspaceAgentsMdSection, loadWorkspaceAgentsMd } from './coreAgentAgentsMd.js';
import { formatWorkspaceSkillsIndexSection, loadWorkspaceSkills } from './coreAgentWorkspaceSkills.js';
import { CoreAgentHarnessMode, DEFAULT_CORE_AGENT_HARNESS_OPTIONS, ICoreAgentHarnessRunOptions } from './coreAgentHarnessTypes.js';
import { CORE_AGENT_DEFAULT_MODEL_ID, isCustomLlmDebugEnabled, stripOpenRouterRoutingSuffix } from '../../../../services/chat/common/coreAgentMode.js';
import { normalizeToolParameters } from '../tools/coreAgentToolUtils.js';
import { CoreAgentRepeatedToolFailureTracker } from './coreAgentHarnessCircuitBreaker.js';
import {
	ensureToolCallIds,
	formatHarnessIterationTrace,
	ICoreAgentHarnessIterationLog,
	summarizeOpenAiMessagesForLog,
	summarizeOpenAiToolDefinitionsForLog,
	truncateForCoreAgentLog,
} from './coreAgentHarnessDebug.js';

export class CoreAgentHarness {

	constructor(
		@ILanguageModelsService private readonly _languageModelsService: ILanguageModelsService,
		@ILanguageModelToolsService private readonly _languageModelToolsService: ILanguageModelToolsService,
		@IChatService private readonly _chatService: IChatService,
		@IWorkspaceContextService private readonly _workspaceContextService: IWorkspaceContextService,
		@IFileService private readonly _fileService: IFileService,
		@ILogService private readonly _logService: ILogService,
	) { }

	async run(
		request: IChatAgentRequest,
		progress: (parts: IChatProgress[]) => void,
		history: IChatAgentHistoryEntry[],
		token: CancellationToken,
		options: ICoreAgentHarnessRunOptions = {},
	): Promise<IChatAgentResult> {
		const userText = request.message?.trim() ?? '';
		if (!userText) {
			progress([{ kind: 'markdownContent', content: new MarkdownString(localize('coreAgent.emptyPrompt', 'Please enter a message.')) }]);
			return {};
		}

		let mode = resolveCoreAgentHarnessMode(request, this._chatService);
		let planContext: string | undefined;
		if (isBuildFromPlanRequest(userText)) {
			planContext = extractPlanContextFromHistory(history);
			if (planContext) {
				mode = CoreAgentHarnessMode.Agent;
			}
		}

		const modelId = this._resolveLanguageModelIdentifier(request.userSelectedModelId);
		const maxIterations = options.maxIterations ?? DEFAULT_CORE_AGENT_HARNESS_OPTIONS.maxIterations;
		const maxRepeatedToolFailures = options.maxRepeatedToolFailures ?? DEFAULT_CORE_AGENT_HARNESS_OPTIONS.maxRepeatedToolFailures;
		const failureTracker = new CoreAgentRepeatedToolFailureTracker(maxRepeatedToolFailures);
		const availableTools = resolveCoreAgentTools(mode, this._languageModelToolsService.getTools(this._languageModelsService.lookupLanguageModel(modelId)));
		const openAiTools = toOpenAiToolDefinitions(availableTools);
		if (openAiTools.length === 0 && mode === CoreAgentHarnessMode.Agent) {
			this._logService.warn(`[CoreAgent] No tools resolved for mode ${mode}; model will not receive tool schemas.`);
		}

		const folders = this._workspaceContextService.getWorkspace().folders;
		const [agentsEntries, skillEntries] = await Promise.all([
			loadWorkspaceAgentsMd(this._fileService, folders, this._logService, token),
			loadWorkspaceSkills(this._fileService, folders, this._logService, token),
		]);
		const agentsMdSection = formatWorkspaceAgentsMdSection(agentsEntries);
		const skillsIndexSection = formatWorkspaceSkillsIndexSection(skillEntries);
		const systemPrompt = buildCoreAgentSystemPrompt(
			mode,
			this._workspaceContextService,
			request.workingDirectory,
			planContext,
			agentsMdSection,
			skillsIndexSection,
		);
		const messages: IChatMessage[] = [
			{
				role: ChatMessageRole.System,
				content: [{ type: 'text', value: systemPrompt }],
			},
			...buildCoreAgentHistoryMessages(history),
			{
				role: ChatMessageRole.User,
				content: [{ type: 'text', value: userText }],
			},
		];

		const countTokens: CountTokensCallback = async () => 0;
		const iterationTrace: ICoreAgentHarnessIterationLog[] = [];
		const debug = isCustomLlmDebugEnabled();

		if (debug) {
			this._logService.info(`[CoreAgent][harness] start mode=${mode} tools=${summarizeOpenAiToolDefinitionsForLog(openAiTools)} maxIterations=${maxIterations}`);
			this._logService.info(`[CoreAgent][harness] system prompt:\n${systemPrompt}`);
		}

		for (let iteration = 0; iteration < maxIterations; iteration++) {
			if (token.isCancellationRequested) {
				break;
			}

			const lmOptions: ICoreAgentLanguageModelRequestOptions = openAiTools.length
				? { tools: openAiTools, toolChoice: 'auto' }
				: {};

			if (debug) {
				const openAiMessages = toOpenAiMessages(messages);
				this._logService.info(`[CoreAgent][harness] iteration ${iteration + 1} request messages (tail):\n${summarizeOpenAiMessagesForLog(openAiMessages)}`);
			}

			let responseText = '';
			const toolUses: IChatResponseToolUsePart[] = [];

			try {
				const response = await this._languageModelsService.sendChatRequest(
					modelId,
					nullExtensionDescription.identifier,
					messages,
					lmOptions,
					token,
				);

				let markdownAccumulated = '';
				for await (const part of response.stream) {
					if (token.isCancellationRequested) {
						break;
					}
					const chunks = Array.isArray(part) ? part : [part];
					for (const chunk of chunks) {
						this._collectResponsePart(chunk, toolUses, delta => {
							markdownAccumulated += delta;
							responseText += delta;
							progress([{ kind: 'markdownContent', content: new MarkdownString(delta) }]);
						});
					}
				}
				await response.result;
			} catch (err) {
				this._logService.error('[CoreAgent] harness iteration failed', err);
				const message = err instanceof Error ? err.message : String(err);
				progress([{ kind: 'markdownContent', content: new MarkdownString(localize('coreAgent.error', 'Core Agent error: {0}', message)) }]);
				return { errorDetails: { message } };
			}

			if (toolUses.length === 0) {
				if (debug) {
					this._logService.info(`[CoreAgent][harness] iteration ${iteration + 1} complete — no tool calls, stopping`);
				}
				if (!responseText.trim()) {
					progress([{ kind: 'markdownContent', content: new MarkdownString(localize('coreAgent.emptyResponse', 'The model returned an empty response.')) }]);
				}
				return {};
			}

			const normalizedToolUses = ensureToolCallIds(toolUses);
			const toolResultsLog: ICoreAgentHarnessIterationLog['toolResults'][number][] = [];
			const iterationLog: ICoreAgentHarnessIterationLog = {
				iteration,
				responseTextPreview: responseText,
				toolCalls: normalizedToolUses.map(toolUse => ({
					name: toolUse.name,
					toolCallId: toolUse.toolCallId,
					parameters: normalizeToolParameters(toolUse.parameters),
				})),
				toolResults: toolResultsLog,
			};

			if (debug) {
				this._logService.info(`[CoreAgent][harness] iteration ${iteration + 1} model tool calls: ${normalizedToolUses.map(t =>
					`${t.name}(${JSON.stringify(normalizeToolParameters(t.parameters))})`).join(', ')}`);
			}

			messages.push(assistantMessageFromResponse(responseText, normalizedToolUses));

			for (const toolUse of normalizedToolUses) {
				if (token.isCancellationRequested) {
					break;
				}

				const toolId = resolveToolIdFromOpenAiName(toolUse.name, availableTools);
				if (!toolId) {
					const errorText = localize('coreAgent.unknownTool', 'Unknown tool: {0}', toolUse.name);
					messages.push({
						role: ChatMessageRole.User,
						content: [toolResultToChatMessagePart(toolUse.toolCallId, [{ kind: 'text', value: errorText }], true)],
					});
					toolResultsLog.push({ toolCallId: toolUse.toolCallId, preview: errorText, isError: true });
					if (this._tripRepeatedToolFailureBreaker(failureTracker, toolUse.name, normalizeToolParameters(toolUse.parameters), errorText, messages, debug)) {
						return {};
					}
					continue;
				}

				const invocation: IToolInvocation = {
					callId: toolUse.toolCallId,
					toolId,
					parameters: normalizeToolParameters(toolUse.parameters),
					context: {
						sessionResource: request.sessionResource,
						workingDirectory: request.workingDirectory,
					},
					chatRequestId: request.requestId,
					chatStreamToolCallId: toolUse.toolCallId,
				};

				try {
					const toolResult = await this._languageModelToolsService.invokeTool(invocation, countTokens, token);
					const textParts: IToolResultTextPart[] = toolResult.content
						.filter((part: IToolResult['content'][number]): part is IToolResultTextPart => part.kind === 'text');
					const resultText = stringifyToolResultContent(toolResult.content) || toolResult.toolResultMessage?.toString() || '(empty result)';
					if (textParts.length === 0 && resultText) {
						textParts.push({ kind: 'text', value: resultText });
					}
					messages.push({
						role: ChatMessageRole.User,
						content: [toolResultToChatMessagePart(invocation.callId, textParts, toolResult.toolResultError)],
					});
					toolResultsLog.push({
						toolCallId: invocation.callId,
						preview: resultText,
						isError: !!toolResult.toolResultError,
					});
					if (toolResult.toolResultError && this._tripRepeatedToolFailureBreaker(
						failureTracker,
						toolUse.name,
						invocation.parameters,
						resultText,
						messages,
						debug,
					)) {
						return {};
					}
				} catch (err) {
					if (token.isCancellationRequested) {
						break;
					}
					const message = err instanceof Error ? err.message : String(err);
					this._logService.warn(`[CoreAgent] tool ${toolId} failed`, err);
					messages.push({
						role: ChatMessageRole.User,
						content: [toolResultToChatMessagePart(invocation.callId, [{ kind: 'text', value: message }], true)],
					});
					toolResultsLog.push({
						toolCallId: invocation.callId,
						preview: message,
						isError: true,
					});
					if (this._tripRepeatedToolFailureBreaker(failureTracker, toolUse.name, invocation.parameters, message, messages, debug)) {
						return {};
					}
				}
			}

			iterationTrace.push(iterationLog);
			if (debug) {
				this._logService.info(`[CoreAgent][harness] iteration ${iteration + 1} tool results: ${iterationLog.toolResults.map(r =>
					`${r.toolCallId}=${truncateForCoreAgentLog(r.preview, 100)}`).join(' | ') || '(none)'}`);
			}
		}

		this._logService.warn(`[CoreAgent][harness] max iterations (${maxIterations}) reached. Trace:\n${formatHarnessIterationTrace(iterationTrace)}`);
		progress([{ kind: 'markdownContent', content: new MarkdownString(localize('coreAgent.maxIterations', 'Stopped after reaching the maximum number of tool iterations.')) }]);
		return {};
	}

	private _resolveLanguageModelIdentifier(userSelectedModelId: string | undefined): string {
		const defaultIdentifier = `${CORE_AGENT_VENDOR}/${CORE_AGENT_DEFAULT_MODEL_ID}`;
		if (!userSelectedModelId) {
			return defaultIdentifier;
		}
		if (this._languageModelsService.lookupLanguageModel(userSelectedModelId)) {
			return userSelectedModelId;
		}
		const withoutRoutingSuffix = stripOpenRouterRoutingSuffix(userSelectedModelId);
		if (withoutRoutingSuffix !== userSelectedModelId && this._languageModelsService.lookupLanguageModel(withoutRoutingSuffix)) {
			return withoutRoutingSuffix;
		}
		if (this._languageModelsService.lookupLanguageModel(defaultIdentifier)) {
			return defaultIdentifier;
		}
		return userSelectedModelId;
	}

	private _tripRepeatedToolFailureBreaker(
		failureTracker: CoreAgentRepeatedToolFailureTracker,
		toolName: string,
		parameters: Record<string, unknown>,
		errorText: string,
		messages: IChatMessage[],
		debug: boolean,
	): boolean {
		if (!failureTracker.recordFailure(toolName, parameters, errorText)) {
			return false;
		}

		const nudge = localize(
			'coreAgent.repeatedToolFailure',
			'Tool {0} failed repeatedly with the same error. Respond with text explaining what you need instead of calling tools again.',
			toolName,
		);
		if (debug) {
			this._logService.warn(`[CoreAgent][harness] circuit breaker tripped for ${toolName} after repeated failures`);
		}
		messages.push({
			role: ChatMessageRole.User,
			content: [{ type: 'text', value: nudge }],
		});
		return true;
	}

	private _collectResponsePart(
		part: IChatResponsePart,
		toolUses: IChatResponseToolUsePart[],
		emitTextDelta: (delta: string) => void,
	): void {
		if (part.type === 'text' && part.value) {
			emitTextDelta(part.value);
		} else if (part.type === 'tool_use') {
			toolUses.push(part);
		}
	}
}
