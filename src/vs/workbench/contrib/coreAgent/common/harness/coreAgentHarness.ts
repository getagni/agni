/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { MarkdownString } from '../../../../../base/common/htmlContent.js';
import { localize } from '../../../../../nls.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { nullExtensionDescription } from '../../../../services/extensions/common/extensions.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { ChatMessageRole, IChatMessage, IChatResponsePart, IChatResponseToolUsePart, ILanguageModelsService } from '../../../chat/common/languageModels.js';
import { IChatProgress, IChatService } from '../../../chat/common/chatService/chatService.js';
import { IChatAgentHistoryEntry, IChatAgentRequest, IChatAgentResult } from '../../../chat/common/participants/chatAgents.js';
import { CountTokensCallback, ILanguageModelToolsService, IToolInvocation, IToolResult, IToolResultTextPart } from '../../../chat/common/tools/languageModelToolsService.js';
import { AskQuestionsToolId } from '../../../chat/common/tools/builtinTools/askQuestionsTool.js';
import { TaskCompleteToolId } from '../../../chat/common/tools/builtinTools/taskCompleteTool.js';
import {
	CORE_AGENT_COMPACTION_CONFIG_KEY,
	CORE_AGENT_DEFAULT_INPUT_WINDOW_TOKENS,
	CORE_AGENT_DEFAULT_MAX_PARALLEL_TOOLS,
	CORE_AGENT_MISSION_CONTROLLER_CONFIG_KEY,
	CORE_AGENT_PARALLEL_SCHEDULER_CONFIG_KEY,
	CORE_AGENT_RUN_SUBAGENT_TOOL_ID,
	CORE_AGENT_STALL_NO_PROGRESS_LIMIT,
	CORE_AGENT_SUBAGENTS_CONFIG_KEY,
	CORE_AGENT_TOOL_OPENAI_NAMES,
	CORE_AGENT_VENDOR,
} from '../coreAgentConstants.js';
import { resolveCoreAgentProviderProfile } from '../coreAgentProviderProfile.js';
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
import { CoreAgentWorkspaceDiscoveryCache } from './coreAgentWorkspaceDiscoveryCache.js';
import { matchingWorkspaceSkills } from './coreAgentWorkspaceSkills.js';
import { formatCoreAgentRequestContextSection, serializeCoreAgentRequestContext } from './coreAgentRequestContext.js';
import { CoreAgentHarnessMode, CoreAgentHarnessStopReason, CoreAgentMissionTerminalState, DEFAULT_CORE_AGENT_HARNESS_OPTIONS, ICoreAgentHarnessRunOptions, ICoreAgentHarnessStructuredOutcome } from './coreAgentHarnessTypes.js';
import { CORE_AGENT_DEFAULT_MODEL_ID, isCustomLlmDebugEnabled, stripOpenRouterRoutingSuffix } from '../../../../services/chat/common/coreAgentMode.js';
import { getStringParam, normalizeToolParameters } from '../tools/coreAgentToolUtils.js';
import { CoreAgentRepeatedToolFailureTracker } from './coreAgentHarnessCircuitBreaker.js';
import { CoreAgentStallDetector } from './coreAgentStallDetector.js';
import {
	ensureToolCallIds,
	formatHarnessIterationTrace,
	ICoreAgentHarnessIterationLog,
	summarizeOpenAiMessagesForLog,
	summarizeOpenAiToolDefinitionsForLog,
	truncateForCoreAgentLog,
} from './coreAgentHarnessDebug.js';
import { CoreAgentHarnessOutcomeCollector, signatureForToolCall } from './coreAgentHarnessOutcome.js';
import { CoreAgentMissionController, evidenceHash } from './coreAgentMissionController.js';
import { classifyCoreAgentTool, CoreAgentToolKind, executeCoreAgentToolBatch, ICoreAgentScheduledToolCall } from './coreAgentToolScheduler.js';
import { compactCoreAgentMessages, estimateCoreAgentTokens, maybeStoreOversizedOutput, CoreAgentArtifactStore } from './coreAgentContextManager.js';
import { filterBlockedToolUses, shouldBlockMutationsForAmbiguity } from './coreAgentAmbiguityGuard.js';

export interface ICoreAgentHarnessResult extends IChatAgentResult {
	structuredOutcome?: ICoreAgentHarnessStructuredOutcome;
}

export class CoreAgentHarness {

	private readonly _discoveryCache = new CoreAgentWorkspaceDiscoveryCache();
	private readonly _artifacts = new CoreAgentArtifactStore();

	constructor(
		@ILanguageModelsService private readonly _languageModelsService: ILanguageModelsService,
		@ILanguageModelToolsService private readonly _languageModelToolsService: ILanguageModelToolsService,
		@IChatService private readonly _chatService: IChatService,
		@IWorkspaceContextService private readonly _workspaceContextService: IWorkspaceContextService,
		@IFileService private readonly _fileService: IFileService,
		@ILogService private readonly _logService: ILogService,
		@IConfigurationService private readonly _configurationService: IConfigurationService,
	) { }

	async run(
		request: IChatAgentRequest,
		progress: (parts: IChatProgress[]) => void,
		history: IChatAgentHistoryEntry[],
		token: CancellationToken,
		options: ICoreAgentHarnessRunOptions = {},
	): Promise<ICoreAgentHarnessResult> {
		const collector = new CoreAgentHarnessOutcomeCollector();
		const finish = (stopReason: CoreAgentHarnessStopReason, extra: IChatAgentResult = {}, terminal?: CoreAgentMissionTerminalState): ICoreAgentHarnessResult => {
			collector.setTerminalState(terminal);
			const outcome = collector.finish(stopReason);
			if (options.collectStructuredOutcome) {
				return { ...extra, structuredOutcome: outcome };
			}
			return extra;
		};

		const userText = request.message?.trim() ?? '';
		if (!userText) {
			progress([{ kind: 'markdownContent', content: new MarkdownString(localize('coreAgent.emptyPrompt', 'Please enter a message.')) }]);
			return finish(CoreAgentHarnessStopReason.EmptyPrompt);
		}

		if (token.isCancellationRequested) {
			return finish(CoreAgentHarnessStopReason.Cancelled, {}, CoreAgentMissionTerminalState.Cancelled);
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
		const profile = resolveCoreAgentProviderProfile(modelId);
		const maxIterations = Math.min(
			options.maxIterations ?? DEFAULT_CORE_AGENT_HARNESS_OPTIONS.maxIterations,
			options.hardIterationCap ?? DEFAULT_CORE_AGENT_HARNESS_OPTIONS.hardIterationCap,
		);
		const maxRepeatedToolFailures = options.maxRepeatedToolFailures ?? DEFAULT_CORE_AGENT_HARNESS_OPTIONS.maxRepeatedToolFailures;
		const failureTracker = new CoreAgentRepeatedToolFailureTracker(maxRepeatedToolFailures);
		const stallDetector = new CoreAgentStallDetector(CORE_AGENT_STALL_NO_PROGRESS_LIMIT, CORE_AGENT_STALL_NO_PROGRESS_LIMIT * 2, CORE_AGENT_STALL_NO_PROGRESS_LIMIT * 3);
		const missionEnabled = this._flag(options.missionController, CORE_AGENT_MISSION_CONTROLLER_CONFIG_KEY, true);
		const parallelEnabled = this._flag(options.parallelScheduler, CORE_AGENT_PARALLEL_SCHEDULER_CONFIG_KEY, true) && profile.parallelToolCalls !== false;
		const compactionEnabled = this._flag(options.compaction, CORE_AGENT_COMPACTION_CONFIG_KEY, true);
		const subagentsEnabled = this._flag(options.subagents, CORE_AGENT_SUBAGENTS_CONFIG_KEY, false);

		const availableTools = resolveCoreAgentTools(mode, this._languageModelToolsService.getTools(this._languageModelsService.lookupLanguageModel(modelId)))
			.filter(tool => subagentsEnabled || tool.id !== CORE_AGENT_RUN_SUBAGENT_TOOL_ID);
		const openAiTools = toOpenAiToolDefinitions(availableTools);
		if (openAiTools.length === 0 && mode === CoreAgentHarnessMode.Agent) {
			this._logService.warn(`[CoreAgent] No tools resolved for mode ${mode}; model will not receive tool schemas.`);
		}

		const folders = this._workspaceContextService.getWorkspace().folders;
		const { agentsMdSection, skillsIndexSection, skills } = await this._discoveryCache.loadSections(this._fileService, folders, this._logService, token);
		const requestContext = serializeCoreAgentRequestContext(request, mode);
		const requestContextSection = formatCoreAgentRequestContextSection(requestContext);
		const systemPrompt = buildCoreAgentSystemPrompt(
			mode,
			this._workspaceContextService,
			request.workingDirectory,
			planContext,
			agentsMdSection,
			skillsIndexSection,
			requestContextSection,
		);
		const mission = new CoreAgentMissionController({
			objective: userText,
			mode,
			planContext,
			matchingSkillPaths: matchingWorkspaceSkills(userText, skills).map(skill => skill.filePath),
			softBudget: options.softProgressBudget,
			hardCap: options.hardIterationCap,
		});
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

		const countTokens: CountTokensCallback = async (text, tok) => this._countTokens(modelId, text, tok ?? token);
		const debug = isCustomLlmDebugEnabled();
		let explanationTurnPending = false;
		let completionReminderSent = false;

		if (debug) {
			this._logService.info(`[CoreAgent][harness] start mode=${mode} tools=${summarizeOpenAiToolDefinitionsForLog(openAiTools)} maxIterations=${maxIterations}`);
			this._logService.info(`[CoreAgent][harness] system prompt:\n${systemPrompt}`);
		}

		for (let iteration = 0; iteration < maxIterations; iteration++) {
			if (token.isCancellationRequested) {
				mission.complete(CoreAgentMissionTerminalState.Cancelled);
				return finish(CoreAgentHarnessStopReason.Cancelled, {}, mission.terminal);
			}

			const budgetTerminal = missionEnabled ? mission.evaluateBudget(iteration) : undefined;
			if (budgetTerminal) {
				mission.complete(budgetTerminal);
				progress([{ kind: 'markdownContent', content: new MarkdownString(localize('coreAgent.budget', 'Stopped because the mission budget was exhausted.')) }]);
				return finish(budgetTerminal === CoreAgentMissionTerminalState.Stuck ? CoreAgentHarnessStopReason.Stuck : CoreAgentHarnessStopReason.BudgetExhausted, {}, budgetTerminal);
			}

			if (compactionEnabled) {
				const compacted = await compactCoreAgentMessages(messages, mission, async text => this._countTokens(modelId, text, token), options.inputWindowTokens ?? CORE_AGENT_DEFAULT_INPUT_WINDOW_TOKENS);
				if (compacted.compacted) {
					messages.length = 0;
					messages.push(...compacted.messages);
				}
			}

			const checkpoint = mission.consumePendingCheckpoint();
			if (checkpoint) {
				messages.push({ role: ChatMessageRole.User, content: [{ type: 'text', value: checkpoint }] });
			}

			const lmOptions: ICoreAgentLanguageModelRequestOptions = openAiTools.length
				? { tools: openAiTools, toolChoice: 'auto' }
				: {};

			if (debug) {
				const openAiMessages = toOpenAiMessages(messages);
				this._logService.info(`[CoreAgent][harness] iteration ${iteration + 1} request messages (tail):\n${summarizeOpenAiMessagesForLog(openAiMessages)}`);
			}

			collector.setApproximateContextTokens(estimateCoreAgentTokens(messages.map(message => JSON.stringify(message)).join('\n')));

			let responseText = '';
			const toolUses: IChatResponseToolUsePart[] = [];
			const isExplanationTurn = explanationTurnPending;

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
						});
					}
				}
				await response.result;

				if (toolUses.length === 0) {
					if (markdownAccumulated.trim()) {
						progress([{ kind: 'markdownContent', content: new MarkdownString(markdownAccumulated) }]);
					}
				} else if (markdownAccumulated.trim()) {
					progress([{ kind: 'progressMessage', content: new MarkdownString(localize('coreAgent.working', 'Working…')) }]);
				}
			} catch (err) {
				this._logService.error('[CoreAgent] harness iteration failed', err);
				const message = err instanceof Error ? err.message : String(err);
				progress([{ kind: 'markdownContent', content: new MarkdownString(localize('coreAgent.error', 'Core Agent error: {0}', message)) }]);
				collector.addError({ message });
				return finish(CoreAgentHarnessStopReason.Error, { errorDetails: { message } }, CoreAgentMissionTerminalState.Failed);
			}

			if (token.isCancellationRequested) {
				mission.complete(CoreAgentMissionTerminalState.Cancelled);
				return finish(CoreAgentHarnessStopReason.Cancelled, {}, mission.terminal);
			}

			if (toolUses.length === 0) {
				collector.addIteration({
					iteration,
					responseTextPreview: responseText,
					toolCalls: [],
					toolResults: [],
				});
				if (debug) {
					this._logService.info(`[CoreAgent][harness] iteration ${iteration + 1} complete — no tool calls, stopping`);
				}
				if (isExplanationTurn) {
					return finish(CoreAgentHarnessStopReason.CircuitBreaker, {}, CoreAgentMissionTerminalState.Failed);
				}
				if (!responseText.trim()) {
					progress([{ kind: 'markdownContent', content: new MarkdownString(localize('coreAgent.emptyResponse', 'The model returned an empty response.')) }]);
					return finish(CoreAgentHarnessStopReason.EmptyOutput);
				}
				if (missionEnabled && mission.changedFiles.length > 0 && !mission.conversational && !completionReminderSent && iteration + 1 < maxIterations) {
					messages.push(assistantMessageFromResponse(responseText, []));
					messages.push({ role: ChatMessageRole.User, content: [{ type: 'text', value: mission.formatReminder('completion') }] });
					completionReminderSent = true;
					continue;
				}
				return finish(CoreAgentHarnessStopReason.Completed);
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

			const ambiguity = shouldBlockMutationsForAmbiguity({
				objective: mission.objective,
				evidenceSummaries: [...mission.evidence.values()].map(entry => entry.summary),
				askedClarification: mission.askedClarification,
				userResolvedTarget: mission.userResolvedTarget,
			});
			const { allowed, blocked } = filterBlockedToolUses(normalizedToolUses, ambiguity.block);
			messages.push(assistantMessageFromResponse(responseText, normalizedToolUses));
			if (blocked.length) {
				const reason = ambiguity.reason ?? 'Ask one focused question before editing or launching.';
				for (const toolUse of blocked) {
					messages.push({
						role: ChatMessageRole.User,
						content: [toolResultToChatMessagePart(toolUse.toolCallId, [{ kind: 'text', value: reason }], true)],
					});
					toolResultsLog.push({ toolCallId: toolUse.toolCallId, preview: reason, isError: true });
					collector.addError({ message: reason, toolCallId: toolUse.toolCallId, toolName: toolUse.name });
				}
			}

			const scheduled: ICoreAgentScheduledToolCall[] = allowed.map(toolUse => ({
				name: toolUse.name,
				toolId: resolveToolIdFromOpenAiName(toolUse.name, availableTools),
				toolCallId: toolUse.toolCallId,
				parameters: normalizeToolParameters(toolUse.parameters),
			}));

			const executed = await executeCoreAgentToolBatch(scheduled, async (call, callToken) => {
				if (!call.toolId) {
					const errorText = localize('coreAgent.unknownTool', 'Unknown tool: {0}', call.name);
					return { errorText, isError: true as const, resultText: errorText, mutating: false, path: undefined as string | undefined, durationMs: 0 };
				}
				const invocation: IToolInvocation = {
					callId: call.toolCallId,
					toolId: call.toolId,
					parameters: call.parameters,
					context: {
						sessionResource: request.sessionResource,
						workingDirectory: request.workingDirectory,
					},
					chatRequestId: request.requestId,
					chatStreamToolCallId: call.toolCallId,
				};
				const started = Date.now();
				try {
					const toolResult = await this._languageModelToolsService.invokeTool(invocation, countTokens, callToken);
					const textParts: IToolResultTextPart[] = toolResult.content
						.filter((part: IToolResult['content'][number]): part is IToolResultTextPart => part.kind === 'text');
					let resultText = stringifyToolResultContent(toolResult.content) || toolResult.toolResultMessage?.toString() || '(empty result)';
					const stored = maybeStoreOversizedOutput(this._artifacts, resultText);
					resultText = stored.text;
					if (textParts.length === 0 && resultText) {
						textParts.push({ kind: 'text', value: resultText });
					} else if (stored.artifactId && textParts[0]) {
						textParts[0] = { kind: 'text', value: resultText };
					}
					const kind = classifyCoreAgentTool(call.toolId ?? call.name);
					const mutating = kind === CoreAgentToolKind.Mutating && call.name !== CORE_AGENT_TOOL_OPENAI_NAMES.taskComplete && call.toolId !== TaskCompleteToolId;
					const path = mutating ? getStringParam(call.parameters, ['filePath', 'path', 'target_file']) : undefined;
					const errorText = typeof toolResult.toolResultError === 'string'
						? toolResult.toolResultError
						: (toolResult.toolResultError ? resultText : undefined);
					return {
						errorText,
						isError: !!toolResult.toolResultError,
						resultText,
						textParts: textParts.length ? textParts : [{ kind: 'text' as const, value: resultText }],
						mutating,
						path,
						durationMs: Date.now() - started,
						toolId: call.toolId,
					};
				} catch (err) {
					if (callToken.isCancellationRequested) {
						throw err;
					}
					const message = err instanceof Error ? err.message : String(err);
					this._logService.warn(`[CoreAgent] tool ${call.toolId} failed`, err);
					return {
						errorText: message,
						isError: true as const,
						resultText: message,
						textParts: [{ kind: 'text' as const, value: message }],
						mutating: false,
						path: undefined,
						durationMs: Date.now() - started,
						toolId: call.toolId,
					};
				}
			}, token, {
				parallel: parallelEnabled,
				maxParallel: options.maxParallelTools ?? profile.maxParallelToolCalls ?? CORE_AGENT_DEFAULT_MAX_PARALLEL_TOOLS,
			});

			let verifiedComplete = false;
			for (const item of executed) {
				const call = item.call;
				const value = item.value;
				const errorText = value?.isError ? (value.errorText || value.resultText) : (item.error instanceof Error ? item.error.message : item.error ? String(item.error) : undefined);
				const resultText = value?.resultText ?? errorText ?? '(empty result)';
				const isError = !!(value?.isError || item.error);
				const textParts = value?.textParts ?? [{ kind: 'text' as const, value: resultText }];
				messages.push({
					role: ChatMessageRole.User,
					content: [toolResultToChatMessagePart(call.toolCallId, textParts, isError)],
				});
				toolResultsLog.push({ toolCallId: call.toolCallId, preview: resultText, isError });
				collector.addNormalizedCall({
					name: call.name,
					toolCallId: call.toolCallId,
					parameters: call.parameters,
					signature: signatureForToolCall(call.name, call.parameters),
					isError,
					durationMs: value?.durationMs ?? item.durationMs,
					mutating: value?.mutating,
				});
				if (isError) {
					collector.addError({ message: resultText, toolCallId: call.toolCallId, toolName: call.name });
				}
				if (value?.mutating && value.path) {
					collector.addMutation({ path: value.path, toolCallId: call.toolCallId });
					mission.recordChangedFile(value.path);
				}
				const progressed = mission.recordEvidence({
					toolCallId: call.toolCallId,
					toolName: call.name,
					summary: resultText.slice(0, 240),
					isError,
					hash: evidenceHash(call.name, call.parameters, resultText),
					iteration,
					mutating: !!value?.mutating,
					path: getStringParam(call.parameters, ['filePath', 'path']),
				});
				stallDetector.record({
					toolName: call.name,
					parameters: call.parameters,
					resultPreview: resultText,
					isError,
					madeProgress: progressed,
				});
				if (call.name === CORE_AGENT_TOOL_OPENAI_NAMES.askQuestions || call.toolId === AskQuestionsToolId) {
					mission.markClarificationAsked();
				}
				if ((call.name === CORE_AGENT_TOOL_OPENAI_NAMES.taskComplete || call.toolId === TaskCompleteToolId) && !isError) {
					const decision = mission.evaluateCompletion({
						summary: String(call.parameters['summary'] ?? resultText),
						acceptanceCriteria: Array.isArray(call.parameters['acceptanceCriteria']) ? call.parameters['acceptanceCriteria'] as string[] : undefined,
						evidenceToolCallIds: Array.isArray(call.parameters['evidenceToolCallIds']) ? call.parameters['evidenceToolCallIds'] as string[] : undefined,
						waivedChecks: call.parameters['waivedChecks'] === true,
					});
					if (decision.accepted) {
						collector.addEvidence({ toolCallId: call.toolCallId, summary: decision.reason });
						verifiedComplete = true;
					} else {
						messages.push({
							role: ChatMessageRole.User,
							content: [{ type: 'text', value: `Completion rejected: ${decision.reason}` }],
						});
					}
				}
				if (isError && this._tripRepeatedToolFailureBreaker(failureTracker, call.name, call.parameters, resultText, messages, debug)) {
					explanationTurnPending = true;
				}
			}

			collector.addIteration(iterationLog);
			if (debug) {
				this._logService.info(`[CoreAgent][harness] iteration ${iteration + 1} tool results: ${iterationLog.toolResults.map(r =>
					`${r.toolCallId}=${truncateForCoreAgentLog(r.preview, 100)}`).join(' | ') || '(none)'}`);
			}

			if (verifiedComplete) {
				return finish(CoreAgentHarnessStopReason.CompletedVerified, {}, CoreAgentMissionTerminalState.CompletedVerified);
			}

			if (isExplanationTurn) {
				return finish(CoreAgentHarnessStopReason.CircuitBreaker, {}, CoreAgentMissionTerminalState.Failed);
			}

			const stall = missionEnabled ? (mission.shouldEscalateStall() ?? 'none') : 'none';
			if (stall === 'stuck') {
				mission.complete(CoreAgentMissionTerminalState.Stuck);
				progress([{ kind: 'markdownContent', content: new MarkdownString(localize('coreAgent.stuck', 'Stopped after repeated no-progress tool calls.')) }]);
				return finish(CoreAgentHarnessStopReason.Stuck, {}, mission.terminal);
			}
			if (stall === 'refocus' || stall === 'replan') {
				mission.noteRefocus();
				mission.setPendingCheckpoint(mission.formatReminder(stall));
			}
		}

		this._logService.warn(`[CoreAgent][harness] max iterations (${maxIterations}) reached. Trace:\n${formatHarnessIterationTrace(collector.trace)}`);
		progress([{ kind: 'markdownContent', content: new MarkdownString(localize('coreAgent.maxIterations', 'Stopped after reaching the maximum number of tool iterations.')) }]);
		mission.complete(CoreAgentMissionTerminalState.BudgetExhausted);
		return finish(CoreAgentHarnessStopReason.MaxIterations, {}, mission.terminal);
	}

	private _flag(override: boolean | undefined, key: string, defaultValue: boolean): boolean {
		if (override !== undefined) {
			return override;
		}
		try {
			const value = this._configurationService?.getValue<boolean>(key);
			return typeof value === 'boolean' ? value : defaultValue;
		} catch {
			return defaultValue;
		}
	}

	private async _countTokens(modelId: string, message: string | IChatMessage, token: CancellationToken): Promise<number> {
		const compute = this._languageModelsService.computeTokenLength;
		if (typeof compute === 'function') {
			try {
				return await compute.call(this._languageModelsService, modelId, message, token);
			} catch {
				// Tests and some providers do not implement token counting.
			}
		}
		return estimateCoreAgentTokens(typeof message === 'string' ? message : JSON.stringify(message));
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
