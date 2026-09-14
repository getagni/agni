/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { MarkdownString } from '../../../../../base/common/htmlContent.js';
import { localize } from '../../../../../nls.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { nullExtensionDescription } from '../../../../services/extensions/common/extensions.js';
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
	CORE_AGENT_STALL_THRASH_LIMIT,
	CORE_AGENT_SUBAGENTS_CONFIG_KEY,
	CORE_AGENT_TOOL_OPENAI_NAMES,
	CORE_AGENT_TURN_WINDOW,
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
import { CORE_AGENT_VISIBLE_TOOL_TURN_WORD_CAP, visiblePrefixByWordLimit } from './prompts/sections/outputEfficiency.js';
import { CoreAgentWorkspaceDiscoveryCache } from './coreAgentWorkspaceDiscoveryCache.js';
import { matchingWorkspaceSkills } from './coreAgentWorkspaceSkills.js';
import { formatCoreAgentRequestContextSection, serializeCoreAgentRequestContext } from './coreAgentRequestContext.js';
import { CoreAgentHarnessMode, CoreAgentHarnessStopReason, CoreAgentMissionTerminalState, DEFAULT_CORE_AGENT_HARNESS_OPTIONS, ICoreAgentHarnessRunOptions, ICoreAgentHarnessStructuredOutcome } from './coreAgentHarnessTypes.js';
import { CORE_AGENT_DEFAULT_MODEL_ID, isCustomLlmDebugEnabled, stripOpenRouterRoutingSuffix } from '../../../../services/chat/common/coreAgentMode.js';
import { getStringParam, normalizeToolParameters } from '../tools/coreAgentToolUtils.js';
import { CoreAgentRepeatedToolFailureTracker } from './coreAgentHarnessCircuitBreaker.js';
import { CoreAgentStallDetector, CoreAgentStallAction } from './coreAgentStallDetector.js';
import { decideCoreAgentAskOutcome } from './coreAgentAskDecision.js';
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
import { createCoreAgentAgento11ySession } from './coreAgentAgento11y.js';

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
		const maxIterations = options.maxIterations;
		const turnWindow = options.turnWindow ?? DEFAULT_CORE_AGENT_HARNESS_OPTIONS.turnWindow ?? CORE_AGENT_TURN_WINDOW;
		const maxRepeatedToolFailures = options.maxRepeatedToolFailures ?? DEFAULT_CORE_AGENT_HARNESS_OPTIONS.maxRepeatedToolFailures;
		const failureTracker = new CoreAgentRepeatedToolFailureTracker(maxRepeatedToolFailures);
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
		});
		const stallDetector = new CoreAgentStallDetector({
			enableThrash: missionEnabled && mode === CoreAgentHarnessMode.Agent && !mission.conversational,
			thrashLimit: CORE_AGENT_STALL_THRASH_LIMIT,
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
		let forceAskNext = false;
		let windowTurn = 0;
		let pendingAskKind: 'stall' | 'window' | undefined;

		if (debug) {
			this._logService.info(`[CoreAgent][harness] start mode=${mode} tools=${summarizeOpenAiToolDefinitionsForLog(openAiTools)} maxIterations=${maxIterations ?? 'unbounded'} turnWindow=${turnWindow}`);
			this._logService.info(`[CoreAgent][harness] system prompt:\n${systemPrompt}`);
		}

		const obs = await createCoreAgentAgento11ySession(request);
		let previousGenerationId: string | undefined;
		const obsTags = {
			surface: request.workingDirectory ? 'agents' : 'chat',
			mode,
		};
		try {
			for (let iteration = 0; ; iteration++) {
				if (maxIterations !== undefined && iteration >= maxIterations) {
					this._logService.warn(`[CoreAgent][harness] max iterations (${maxIterations}) reached. Trace:\n${formatHarnessIterationTrace(collector.trace)}`);
					progress([{ kind: 'markdownContent', content: new MarkdownString(localize('coreAgent.maxIterations', 'Stopped after reaching the maximum number of tool iterations.')) }]);
					return finish(CoreAgentHarnessStopReason.MaxIterations);
				}
				if (token.isCancellationRequested) {
					mission.complete(CoreAgentMissionTerminalState.Cancelled);
					return finish(CoreAgentHarnessStopReason.Cancelled, {}, mission.terminal);
				}

				windowTurn++;
				const windowAsk = missionEnabled && mode === CoreAgentHarnessMode.Agent && windowTurn === turnWindow;
				const askThisTurn = missionEnabled && (forceAskNext || windowAsk);
				if (askThisTurn) {
					pendingAskKind = windowAsk ? 'window' : 'stall';
					forceAskNext = false;
				}

				if (compactionEnabled) {
					const compacted = await compactCoreAgentMessages(messages, mission, async text => this._countTokens(modelId, text, token), options.inputWindowTokens ?? CORE_AGENT_DEFAULT_INPUT_WINDOW_TOKENS);
					if (compacted.compacted) {
						messages.length = 0;
						messages.push(...compacted.messages);
					}
				}

				const checkpoint = mission.consumePendingCheckpoint();
				if (askThisTurn) {
					messages.push({ role: ChatMessageRole.User, content: [{ type: 'text', value: mission.formatReminder('ask') }] });
				} else if (checkpoint) {
					messages.push({ role: ChatMessageRole.User, content: [{ type: 'text', value: checkpoint }] });
					stallDetector.noteThinkSent();
				}

				const lmOptions: ICoreAgentLanguageModelRequestOptions = openAiTools.length
					? { tools: openAiTools, toolChoice: askThisTurn ? { type: 'function', function: { name: CORE_AGENT_TOOL_OPENAI_NAMES.askQuestions } } : 'auto' }
					: {};

				if (debug) {
					const openAiMessages = toOpenAiMessages(messages);
					this._logService.info(`[CoreAgent][harness] iteration ${iteration + 1} request messages (tail):\n${summarizeOpenAiMessagesForLog(openAiMessages)}`);
				}

				collector.setApproximateContextTokens(estimateCoreAgentTokens(messages.map(message => JSON.stringify(message)).join('\n')));

				let responseText = '';
				const toolUses: IChatResponseToolUsePart[] = [];
				const isExplanationTurn = explanationTurnPending;
				const generation = obs?.startGeneration({
					modelName: modelId,
					messages,
					systemPrompt,
					parentGenerationIds: previousGenerationId ? [previousGenerationId] : undefined,
					conversationTitle: userText.slice(0, 80),
					tags: obsTags,
				});

				try {
					const response = await this._languageModelsService.sendChatRequest(
						modelId,
						nullExtensionDescription.identifier,
						messages,
						lmOptions,
						token,
					);

					const thinkingId = `core-agent-thinking-${iteration}`;
					let thinkingSeen = false;
					for await (const part of response.stream) {
						if (token.isCancellationRequested) {
							break;
						}
						const chunks = Array.isArray(part) ? part : [part];
						for (const chunk of chunks) {
							this._collectResponsePart(chunk, toolUses, delta => {
								generation?.noteFirstToken();
								responseText += delta;
							}, thinkingDelta => {
								generation?.noteFirstToken();
								thinkingSeen = true;
								progress([{ kind: 'thinking', value: thinkingDelta, id: thinkingId }]);
							});
						}
					}
					await response.result;
					if (thinkingSeen) {
						progress([{ kind: 'thinking', value: '', id: thinkingId }]);
					}
					if (responseText.trim()) {
						const visible = toolUses.length
							? visiblePrefixByWordLimit(responseText, CORE_AGENT_VISIBLE_TOOL_TURN_WORD_CAP)
							: responseText;
						if (visible.trim()) {
							progress([{ kind: 'markdownContent', content: new MarkdownString(visible) }]);
						}
					}
					generation?.complete({
						responseText,
						toolUses,
						stopReason: token.isCancellationRequested ? 'cancelled' : (toolUses.length ? 'tool_calls' : 'stop'),
					});
				} catch (err) {
					generation?.complete({
						responseText,
						toolUses,
						stopReason: 'error',
						error: err,
					});
					this._logService.error('[CoreAgent] harness iteration failed', err);
					const message = err instanceof Error ? err.message : String(err);
					progress([{ kind: 'markdownContent', content: new MarkdownString(localize('coreAgent.error', 'Core Agent error: {0}', message)) }]);
					collector.addError({ message });
					return finish(CoreAgentHarnessStopReason.Error, { errorDetails: { message } }, CoreAgentMissionTerminalState.Failed);
				}
				previousGenerationId = generation?.id;
				obs?.endIteration({
					stepName: 'iteration',
					generationId: generation?.id,
					toolNames: toolUses.map(toolUse => toolUse.name),
				});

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
						this._logService.info(`[CoreAgent][harness] iteration ${iteration + 1} complete — no tool calls${askThisTurn ? ' (forced ask)' : ', stopping'}`);
					}
					if (askThisTurn) {
						messages.push(assistantMessageFromResponse(responseText, []));
						const decision = await this._fallbackAskQuestions(request, mission, pendingAskKind ?? 'stall', countTokens, token, messages);
						if (decision === 'stop' || decision === 'unavailable') {
							return this._stopForUserDecision(mission, finish, progress, decision === 'unavailable'
								? localize('coreAgent.needDecision', 'I need a decision to continue.')
								: undefined);
						}
						stallDetector.resetEpisode();
						windowTurn = 0;
						pendingAskKind = undefined;
						continue;
					}
					if (isExplanationTurn) {
						return finish(CoreAgentHarnessStopReason.CircuitBreaker, {}, CoreAgentMissionTerminalState.Failed);
					}
					if (!responseText.trim()) {
						progress([{ kind: 'markdownContent', content: new MarkdownString(localize('coreAgent.emptyResponse', 'The model returned an empty response.')) }]);
						return finish(CoreAgentHarnessStopReason.EmptyOutput);
					}
					if (missionEnabled && mode === CoreAgentHarnessMode.Agent && !mission.conversational) {
						const decision = mission.evaluateCompletion({ summary: responseText.trim() });
						if (decision.accepted) {
							return finish(CoreAgentHarnessStopReason.CompletedVerified, {}, CoreAgentMissionTerminalState.CompletedVerified);
						}
					}
					if (missionEnabled && mission.changedFiles.length > 0 && !mission.conversational && !completionReminderSent && (maxIterations === undefined || iteration + 1 < maxIterations)) {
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
				const hasAskQuestions = normalizedToolUses.some(toolUse =>
					toolUse.name === CORE_AGENT_TOOL_OPENAI_NAMES.askQuestions || resolveToolIdFromOpenAiName(toolUse.name, availableTools) === AskQuestionsToolId);
				messages.push(assistantMessageFromResponse(responseText, normalizedToolUses));
				if (askThisTurn && !hasAskQuestions) {
					for (const toolUse of normalizedToolUses) {
						const skipped = 'Skipped: need a user decision before more tools.';
						messages.push({
							role: ChatMessageRole.User,
							content: [toolResultToChatMessagePart(toolUse.toolCallId, [{ kind: 'text', value: skipped }], true)],
						});
						toolResultsLog.push({ toolCallId: toolUse.toolCallId, preview: skipped, isError: true });
					}
					collector.addIteration(iterationLog);
					const decision = await this._fallbackAskQuestions(request, mission, pendingAskKind ?? 'stall', countTokens, token, messages);
					if (decision === 'stop' || decision === 'unavailable') {
						return this._stopForUserDecision(mission, finish, progress, decision === 'unavailable'
							? localize('coreAgent.needDecision', 'I need a decision to continue.')
							: undefined);
					}
					stallDetector.resetEpisode();
					windowTurn = 0;
					pendingAskKind = undefined;
					continue;
				}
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
					const toolObs = obs?.startTool({
						toolName: call.name,
						toolCallId: call.toolCallId,
						requestModel: modelId,
					});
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
						toolObs?.complete({
							arguments: call.parameters,
							result: resultText,
							error: errorText,
						});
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
							toolObs?.complete({ arguments: call.parameters, error: err });
							throw err;
						}
						const message = err instanceof Error ? err.message : String(err);
						this._logService.warn(`[CoreAgent] tool ${call.toolId} failed`, err);
						toolObs?.complete({ arguments: call.parameters, error: err });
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
				let stallAction: CoreAgentStallAction = 'none';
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
					const evidence = mission.recordEvidence({
						toolCallId: call.toolCallId,
						toolName: call.name,
						summary: resultText.slice(0, 240),
						isError,
						hash: evidenceHash(call.name, call.parameters, resultText),
						iteration,
						mutating: !!value?.mutating,
						path: getStringParam(call.parameters, ['filePath', 'path']),
					});
					if (missionEnabled) {
						const kind = classifyCoreAgentTool(call.toolId ?? call.name);
						stallAction = stallDetector.record({
							toolName: call.name,
							parameters: call.parameters,
							resultPreview: resultText,
							isError,
							novelHash: evidence.novelHash,
							mutating: !!value?.mutating,
							verification: evidence.verification && !isError,
							isReadSearch: kind === CoreAgentToolKind.ReadOnly,
							isAskQuestions: call.name === CORE_AGENT_TOOL_OPENAI_NAMES.askQuestions || call.toolId === AskQuestionsToolId,
						});
					}
					if (call.name === CORE_AGENT_TOOL_OPENAI_NAMES.askQuestions || call.toolId === AskQuestionsToolId) {
						mission.markClarificationAsked();
						if (!isError && decideCoreAgentAskOutcome(resultText) === 'stop') {
							return this._stopForUserDecision(mission, finish, progress);
						}
						if (!isError) {
							stallDetector.resetEpisode();
							windowTurn = 0;
							pendingAskKind = undefined;
							stallAction = 'none';
						}
					}
					if ((call.name === CORE_AGENT_TOOL_OPENAI_NAMES.taskComplete || call.toolId === TaskCompleteToolId) && !isError) {
						const decision = mission.evaluateCompletion({
							summary: String(call.parameters['summary'] ?? resultText),
							acceptanceCriteria: Array.isArray(call.parameters['acceptanceCriteria']) ? call.parameters['acceptanceCriteria'] as string[] : undefined,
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

				if (missionEnabled && stallAction === 'think') {
					mission.noteRefocus();
					mission.setPendingCheckpoint(mission.formatReminder('think'));
					stallDetector.noteThinkSent();
				} else if (missionEnabled && stallAction === 'ask') {
					forceAskNext = true;
					mission.setPendingCheckpoint(mission.formatReminder('ask'));
				}
			}
		} finally {
			await obs?.flush();
		}
	}

	private _stopForUserDecision(
		mission: CoreAgentMissionController,
		finish: (stopReason: CoreAgentHarnessStopReason, extra?: IChatAgentResult, terminal?: CoreAgentMissionTerminalState) => ICoreAgentHarnessResult,
		progress: (parts: IChatProgress[]) => void,
		message?: string,
	): ICoreAgentHarnessResult {
		mission.complete(CoreAgentMissionTerminalState.BlockedUserInput);
		if (message) {
			progress([{ kind: 'markdownContent', content: new MarkdownString(message) }]);
		}
		return finish(CoreAgentHarnessStopReason.BlockedUserInput, {}, mission.terminal);
	}

	private async _fallbackAskQuestions(
		request: IChatAgentRequest,
		mission: CoreAgentMissionController,
		kind: 'stall' | 'window',
		countTokens: CountTokensCallback,
		token: CancellationToken,
		messages: IChatMessage[],
	): Promise<'stop' | 'continue' | 'unavailable'> {
		const lastEvidence = [...mission.evidence.values()].at(-1)?.summary ?? '(none)';
		const callId = generateUuid();
		const parameters = {
			questions: [{
				header: kind === 'window' ? 'Continue?' : 'Stuck',
				question: `Not converging on: ${mission.objective.slice(0, 180)}`,
				message: lastEvidence.slice(0, 200),
				options: [
					{ label: 'Continue', recommended: true },
					{ label: 'Change approach' },
					{ label: 'Stop here' },
				],
				allowFreeformInput: true,
			}],
		};
		try {
			const toolResult = await this._languageModelToolsService.invokeTool({
				callId,
				toolId: AskQuestionsToolId,
				parameters,
				context: {
					sessionResource: request.sessionResource,
					workingDirectory: request.workingDirectory,
				},
				chatRequestId: request.requestId,
				chatStreamToolCallId: callId,
			}, countTokens, token);
			const resultText = stringifyToolResultContent(toolResult.content) || '(empty result)';
			messages.push({
				role: ChatMessageRole.User,
				content: [{ type: 'text', value: `User decision: ${resultText}` }],
			});
			return decideCoreAgentAskOutcome(resultText);
		} catch (err) {
			if (token.isCancellationRequested) {
				throw err;
			}
			this._logService.warn('[CoreAgent] fallback askQuestions failed', err);
			return 'unavailable';
		}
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
		emitThinkingDelta: (delta: string) => void,
	): void {
		if (part.type === 'text' && part.value) {
			emitTextDelta(part.value);
		} else if (part.type === 'thinking') {
			const value = Array.isArray(part.value) ? part.value.join('') : (part.value ?? '');
			if (value) {
				emitThinkingDelta(value);
			}
		} else if (part.type === 'tool_use') {
			toolUses.push(part);
		}
	}
}
