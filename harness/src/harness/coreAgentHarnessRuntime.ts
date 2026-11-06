/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Agni. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0. See LICENSE.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import { CancellationToken, generateUuid, localize, Logger, AgentProgress, ChatMessageRole, AgentMessage, ResponsePart, ToolCallPart, ModelResponse, HistoryEntry, AgentRequest, AgentResult, AskQuestionsToolId, TaskCompleteToolId, CountTokensCallback, ToolDefinition, ToolInvocation, ToolResult, ToolTextPart } from '../contracts.js';
import {
	CORE_AGENT_COMPACTION_CONFIG_KEY,
	CORE_AGENT_DEFAULT_INPUT_WINDOW_TOKENS,
	CORE_AGENT_COMPACTION_TARGET_TOKENS,
	CORE_AGENT_DEFAULT_MAX_PARALLEL_TOOLS,
	CORE_AGENT_MISSION_CONTROLLER_CONFIG_KEY,
	CORE_AGENT_PARALLEL_SCHEDULER_CONFIG_KEY,
	CORE_AGENT_RUN_SHELL_TOOL_ID,
	CORE_AGENT_RUN_SUBAGENT_TOOL_ID,
	CORE_AGENT_STALL_THRASH_LIMIT,
	CORE_AGENT_SUBAGENTS_CONFIG_KEY,
	CORE_AGENT_TOOL_OPENAI_NAMES,
	CORE_AGENT_TURN_WINDOW
} from '../coreAgentConstants.js';
import { ICoreAgentProviderProfile } from '../coreAgentProviderProfiles.js';
import { ICoreAgentLanguageModelRequestOptions, resolveToolIdFromOpenAiName, toOpenAiMessages, toOpenAiToolDefinitions } from '../openAiChatCompletions.js';
import { getStringParam, normalizeToolParameters } from '../tools/coreAgentToolUtils.js';
import { ICoreAgentAgento11ySession, ICoreAgentModelResult } from './coreAgentAgento11y.js';
import { filterBlockedToolUses, shouldBlockMutationsForAmbiguity } from './coreAgentAmbiguityGuard.js';
import { decideCoreAgentAskOutcome } from './coreAgentAskDecision.js';
import { compactCoreAgentMessages, CoreAgentArtifactStore, estimateCoreAgentTokens, maybeStoreOversizedOutput } from './coreAgentContextManager.js';
import { CoreAgentRepeatedToolFailureTracker } from './coreAgentHarnessCircuitBreaker.js';
import {
	ensureToolCallIds,
	formatHarnessIterationTrace,
	ICoreAgentHarnessIterationLog,
	summarizeOpenAiMessagesForLog,
	summarizeOpenAiToolDefinitionsForLog,
	truncateForCoreAgentLog,
} from './coreAgentHarnessDebug.js';
import { CoreAgentHarnessOutcomeCollector, signatureForToolCall } from './coreAgentHarnessOutcome.js';
import { CoreAgentHarnessMode, CoreAgentHarnessStopReason, CoreAgentMissionTerminalState, DEFAULT_CORE_AGENT_HARNESS_OPTIONS, ICoreAgentHarnessRunOptions, ICoreAgentHarnessStructuredOutcome } from './coreAgentHarnessTypes.js';
import { CoreAgentMissionController, evidenceHash } from './coreAgentMissionController.js';
import { CoreAgentStallAction, CoreAgentStallDetector } from './coreAgentStallDetector.js';
import { classifyCoreAgentTool, CoreAgentToolKind, executeCoreAgentToolBatch, ICoreAgentScheduledToolCall } from './coreAgentToolScheduler.js';
import {
	assistantMessageFromResponse,
	stringifyToolResultContent,
	toolResultToChatMessagePart
} from './coreAgentToolSelector.js';
import { CORE_AGENT_VISIBLE_TOOL_TURN_WORD_CAP, visiblePrefixByWordLimit } from './prompts/sections/outputEfficiency.js';
import { endCoreAgentSpan, startCoreAgentSpan, withCoreAgentSpan } from './coreAgentTracing.js';
import type { Span } from '@opentelemetry/api';

export interface ICoreAgentHarnessHost {
	readonly log: Pick<Logger, 'info' | 'warn' | 'error'>;
	prepare(request: AgentRequest, history: HistoryEntry[], token: CancellationToken): Promise<{
		mode: CoreAgentHarnessMode;
		modelId: string;
		profile: ICoreAgentProviderProfile;
		systemPrompt: string;
		planContext?: string;
		matchingSkillPaths: string[];
		tools: ToolDefinition[];
		messages: AgentMessage[];
	}>;
	sendChatRequest(model: string, messages: AgentMessage[], options: ICoreAgentLanguageModelRequestOptions, token: CancellationToken): Promise<Omit<ModelResponse, 'result'> & { result: Promise<ICoreAgentModelResult | undefined> }>;
	invokeTool(invocation: ToolInvocation, countTokens: CountTokensCallback, token: CancellationToken): Promise<ToolResult>;
	countTokens?(model: string, message: string | AgentMessage, token: CancellationToken): Promise<number>;
	getFlag?(key: string): boolean | undefined;
	debug?(): boolean;
	createObservabilitySession?(request: AgentRequest): Promise<ICoreAgentAgento11ySession | undefined>;
	getConversationSpan?(): Span;
	beginUserQuestionWait?(runSpan: Span): boolean;
}

export interface ICoreAgentHarnessResult extends AgentResult {
	structuredOutcome?: ICoreAgentHarnessStructuredOutcome;
}

export class CoreAgentHarnessRuntime {

	private readonly _artifacts = new CoreAgentArtifactStore();

	constructor(private readonly host: ICoreAgentHarnessHost) { }

	async run(
		request: AgentRequest,
		progress: (parts: AgentProgress[]) => void,
		history: HistoryEntry[],
		token: CancellationToken,
		options: ICoreAgentHarnessRunOptions = {},
	): Promise<ICoreAgentHarnessResult> {
		const collector = new CoreAgentHarnessOutcomeCollector();
		const finish = (stopReason: CoreAgentHarnessStopReason, extra: AgentResult = {}, terminal?: CoreAgentMissionTerminalState): ICoreAgentHarnessResult => {
			collector.setTerminalState(terminal);
			const outcome = collector.finish(stopReason);
			if (options.collectStructuredOutcome) {
				return { ...extra, structuredOutcome: outcome };
			}
			return extra;
		};

		const userText = request.message?.trim() ?? '';
		if (!userText && !request.images?.length) {
			progress([{ kind: 'markdownContent', content: { value: localize('coreAgent.emptyPrompt', 'Please enter a message.') } }]);
			return finish(CoreAgentHarnessStopReason.EmptyPrompt);
		}

		if (token.isCancellationRequested) {
			return finish(CoreAgentHarnessStopReason.Cancelled, {}, CoreAgentMissionTerminalState.Cancelled);
		}

		const { mode, modelId, profile, systemPrompt, planContext, matchingSkillPaths, tools, messages: historyMessages } = await this.host.prepare(request, history, token);
		const maxIterations = options.maxIterations;
		const turnWindow = options.turnWindow ?? DEFAULT_CORE_AGENT_HARNESS_OPTIONS.turnWindow ?? CORE_AGENT_TURN_WINDOW;
		const maxRepeatedToolFailures = options.maxRepeatedToolFailures ?? DEFAULT_CORE_AGENT_HARNESS_OPTIONS.maxRepeatedToolFailures;
		const failureTracker = new CoreAgentRepeatedToolFailureTracker(maxRepeatedToolFailures);
		const missionEnabled = this._flag(options.missionController, CORE_AGENT_MISSION_CONTROLLER_CONFIG_KEY, true);
		const parallelEnabled = this._flag(options.parallelScheduler, CORE_AGENT_PARALLEL_SCHEDULER_CONFIG_KEY, true) && profile.parallelToolCalls !== false;
		const compactionEnabled = this._flag(options.compaction, CORE_AGENT_COMPACTION_CONFIG_KEY, true);
		const subagentsEnabled = this._flag(options.subagents, CORE_AGENT_SUBAGENTS_CONFIG_KEY, false);

		const availableTools = tools.filter(tool => subagentsEnabled || tool.id !== CORE_AGENT_RUN_SUBAGENT_TOOL_ID);
		const openAiTools = toOpenAiToolDefinitions(availableTools);
		if (openAiTools.length === 0 && mode === CoreAgentHarnessMode.Agent) {
			this.host.log.warn(`[CoreAgent] No tools resolved for mode ${mode}; model will not receive tool schemas.`);
		}

		const mission = new CoreAgentMissionController({
			objective: userText,
			mode,
			planContext,
			matchingSkillPaths,
		});
		const stallDetector = new CoreAgentStallDetector({
			enableThrash: missionEnabled && mode === CoreAgentHarnessMode.Agent && !mission.conversational,
			thrashLimit: CORE_AGENT_STALL_THRASH_LIMIT,
		});
		const messages: AgentMessage[] = [
			{
				role: ChatMessageRole.System,
				content: [{ type: 'text', value: systemPrompt }],
			},
			...historyMessages,
			{
				role: ChatMessageRole.User,
				content: [
					...(userText ? [{ type: 'text' as const, value: userText }] : []),
					...(request.images ?? []).map(image => ({ type: 'image' as const, ...image })),
				],
			},
		];

		const countTokens: CountTokensCallback = async (text, tok) => this._countTokens(modelId, text, tok ?? token);
		const debug = this.host.debug?.() ?? false;
		let explanationTurnPending = false;
		let completionReminderSent = false;
		let forceAskNext = false;
		let windowTurn = 0;
		let pendingAskKind: 'stall' | 'window' | undefined;
		let lastCompactionCheckIteration = Number.NEGATIVE_INFINITY;
		let approximateContextTokens = 0;

		if (debug) {
			this.host.log.info(`[CoreAgent][harness] start mode=${mode} tools=${summarizeOpenAiToolDefinitionsForLog(openAiTools)} maxIterations=${maxIterations ?? 'unbounded'} turnWindow=${turnWindow}`);
			this.host.log.info(`[CoreAgent][harness] system prompt:\n${systemPrompt}`);
		}

		const obs = await this.host.createObservabilitySession?.(request);
		const runSpan = startCoreAgentSpan('core_agent.run', {
			'core_agent.mode': mode,
			'core_agent.model': modelId,
			'core_agent.surface': request.workingDirectory ? 'agents' : 'chat',
		}, this.host.getConversationSpan?.());
		let keepRunSpanOpenForUser = false;
		const beginUserQuestionWait = () => {
			keepRunSpanOpenForUser = (this.host.beginUserQuestionWait?.(runSpan) ?? false) || keepRunSpanOpenForUser;
		};
		let previousGenerationId: string | undefined;
		let previousGenerationCompletedAt: number | undefined;
		const obsTags = {
			surface: request.workingDirectory ? 'agents' : 'chat',
			mode,
		};
		try {
			for (let iteration = 0; ; iteration++) {
				if (maxIterations !== undefined && iteration >= maxIterations) {
					this.host.log.warn(`[CoreAgent][harness] max iterations (${maxIterations}) reached. Trace:\n${formatHarnessIterationTrace(collector.trace)}`);
					progress([{ kind: 'markdownContent', content: { value: localize('coreAgent.maxIterations', 'Stopped after reaching the maximum number of tool iterations.') } }]);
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

				if (compactionEnabled && iteration - lastCompactionCheckIteration >= 4) {
					lastCompactionCheckIteration = iteration;
					const compacted = await withCoreAgentSpan('core_agent.compaction', { 'core_agent.iteration': iteration + 1 }, () => compactCoreAgentMessages(
						messages,
						mission,
						async text => this._countTokens(modelId, text, token),
						Math.min(options.inputWindowTokens ?? CORE_AGENT_DEFAULT_INPUT_WINDOW_TOKENS, CORE_AGENT_COMPACTION_TARGET_TOKENS),
						async olderMessages => {
							progress([{ kind: 'status', activity: 'Summarizing earlier conversation to keep the next request fast…' }]);
							const request: AgentMessage[] = [
								{ role: ChatMessageRole.System, content: [{ type: 'text', value: 'You summarize prior conversation context for an agent that must continue the same task. Preserve concrete decisions, constraints, user intent, completed work, important findings, file paths, and unresolved questions. Keep the summary concise but useful. Do not claim omitted details are retrievable.' }] },
								{ role: ChatMessageRole.User, content: [{ type: 'text', value: `Summarize this earlier conversation context for continuation:\n\n${olderMessages.map(message => `${message.role}: ${message.content.map(part => part.type === 'text' ? part.value : part.type === 'tool_result' ? part.value.map(value => value.type === 'text' ? value.value : '').join('') : part.type === 'tool_use' ? `${part.name}(${JSON.stringify(part.parameters)})` : '[image attachment omitted]').join('\n')}`).join('\n\n')}` }] },
							];
							const response = await this.host.sendChatRequest(modelId, request, {}, token);
							let summary = '';
							for await (const part of response.stream) {
								if (part.type === 'text') { summary += part.value; }
							}
							await response.result;
							if (!summary.trim()) { throw new Error('Conversation summarization returned no text.'); }
							return summary.trim();
						},
					), runSpan);
					if (compacted.compacted) {
						messages.length = 0;
						messages.push(...compacted.messages);
					}
					progress([{ kind: 'status', activity: undefined }]);
					approximateContextTokens = compacted.estimatedTokens;
				}
				if (!compactionEnabled && iteration === 0) {
					approximateContextTokens = estimateCoreAgentTokens(messages.map(message => JSON.stringify(message)).join('\n'));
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
					this.host.log.info(`[CoreAgent][harness] iteration ${iteration + 1} request messages (tail):\n${summarizeOpenAiMessagesForLog(openAiMessages)}`);
				}

				collector.setApproximateContextTokens(approximateContextTokens);

				let responseText = '';
				const toolUses: ToolCallPart[] = [];
				const isExplanationTurn = explanationTurnPending;
				if (previousGenerationCompletedAt !== undefined) {
					runSpan.addEvent('core_agent.generation_gap', {
						'core_agent.next_iteration': iteration + 1,
						'core_agent.generation_gap_ms': Math.max(0, Math.round(performance.now() - previousGenerationCompletedAt)),
					});
				}
				const generation = obs?.startGeneration({
					modelName: modelId,
					messages,
					systemPrompt,
					parentGenerationIds: previousGenerationId ? [previousGenerationId] : undefined,
					conversationTitle: userText.slice(0, 80),
					tags: obsTags,
				});

				try {
					const response = await withCoreAgentSpan('core_agent.model_request', {
						'core_agent.iteration': iteration + 1,
						'gen_ai.request.model': modelId,
					}, () => this.host.sendChatRequest(modelId, messages, lmOptions, token), runSpan);

					const thinkingId = `core-agent-thinking-${iteration}`;
					let thinkingSeen = false;
					await withCoreAgentSpan('core_agent.model_stream', { 'core_agent.iteration': iteration + 1 }, async () => {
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
					}, runSpan);
					const modelResult = await withCoreAgentSpan('core_agent.model_result', { 'core_agent.iteration': iteration + 1 }, () => response.result, runSpan);
					if (thinkingSeen) {
						progress([{ kind: 'thinking', value: '', id: thinkingId }]);
					}
					if (responseText.trim()) {
						const visible = toolUses.length
							? visiblePrefixByWordLimit(responseText, CORE_AGENT_VISIBLE_TOOL_TURN_WORD_CAP)
							: responseText;
						if (visible.trim()) {
							progress([{ kind: 'markdownContent', content: { value: visible } }]);
						}
					}
					generation?.complete({
						...modelResult,
						responseText,
						toolUses,
						stopReason: token.isCancellationRequested ? 'cancelled' : (toolUses.length ? 'tool_calls' : 'stop'),
					});
					previousGenerationCompletedAt = performance.now();
				} catch (err) {
					generation?.complete({
						responseText,
						toolUses,
						stopReason: 'error',
						error: err,
					});
					this.host.log.error('[CoreAgent] harness iteration failed', err);
					const message = err instanceof Error ? err.message : String(err);
					progress([{ kind: 'markdownContent', content: { value: localize('coreAgent.error', 'Agni error: {0}', message) } }]);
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
						this.host.log.info(`[CoreAgent][harness] iteration ${iteration + 1} complete — no tool calls${askThisTurn ? ' (forced ask)' : ', stopping'}`);
					}
					if (askThisTurn) {
						messages.push(assistantMessageFromResponse(responseText, []));
						const decision = await this._fallbackAskQuestions(request, mission, pendingAskKind ?? 'stall', countTokens, token, messages, beginUserQuestionWait);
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
						progress([{ kind: 'markdownContent', content: { value: localize('coreAgent.emptyResponse', 'The model returned an empty response.') } }]);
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
					this.host.log.info(`[CoreAgent][harness] iteration ${iteration + 1} model tool calls: ${normalizedToolUses.map(t =>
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
					const decision = await this._fallbackAskQuestions(request, mission, pendingAskKind ?? 'stall', countTokens, token, messages, beginUserQuestionWait);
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

				const executed = await withCoreAgentSpan('core_agent.tool_batch', { 'core_agent.iteration': iteration + 1, 'core_agent.tool_count': scheduled.length }, batchSpan => executeCoreAgentToolBatch(scheduled, async (call, callToken) => {
					if (!call.toolId) {
						const errorText = localize('coreAgent.unknownTool', 'Unknown tool: {0}', call.name);
						return { errorText, isError: true as const, resultText: errorText, mutating: false, path: undefined as string | undefined, durationMs: 0 };
					}
					const invocation: ToolInvocation = {
						callId: call.toolCallId,
						toolId: call.toolId,
						parameters: call.parameters,
						context: {
							sessionResource: request.sessionResource,
							workingDirectory: request.workingDirectory,
							recordModelDecision: obs ? record => {
								try {
									const generation = obs.startGeneration({
										modelName: record.modelName,
										modelProvider: record.provider,
										messages: [{ role: ChatMessageRole.User, content: [{ type: 'text', value: record.input }] }],
										parentGenerationIds: previousGenerationId ? [previousGenerationId] : undefined,
										tags: { ...obsTags, call_type: 'shell_safety_decision' },
									});
									generation.noteFirstToken();
									generation.complete({ responseId: record.responseId, responseModel: record.responseModel ?? record.modelName, usage: record.usage, responseText: record.output, stopReason: record.error ? 'error' : 'completed', error: record.error });
								} catch (error) {
									this.host.log.warn('[CoreAgent][agento11y] Jev decision export failed', error);
								}
							} : undefined,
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
						if (call.toolId === AskQuestionsToolId || call.name === CORE_AGENT_TOOL_OPENAI_NAMES.askQuestions) {
							beginUserQuestionWait();
						}
						const toolResult = await withCoreAgentSpan('core_agent.tool.execute', {
							'core_agent.tool.name': call.name,
							'core_agent.iteration': iteration + 1,
						}, () => this.host.invokeTool(invocation, countTokens, callToken), batchSpan ?? runSpan);
						const textParts: ToolTextPart[] = toolResult.content
							.filter((part: ToolResult['content'][number]): part is ToolTextPart => part.kind === 'text');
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
						this.host.log.warn(`[CoreAgent] tool ${call.toolId} failed`, err);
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
				}), runSpan);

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
					if (!isError && (call.name === CORE_AGENT_TOOL_OPENAI_NAMES.runShell || call.toolId === CORE_AGENT_RUN_SHELL_TOOL_ID) && resultText.startsWith('SHELL_APPROVAL_REQUIRED:')) {
						return this._stopForUserDecision(mission, finish, progress);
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
					this.host.log.info(`[CoreAgent][harness] iteration ${iteration + 1} tool results: ${iterationLog.toolResults.map(r =>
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
			if (!keepRunSpanOpenForUser) { endCoreAgentSpan(runSpan); }
			// A final answer should not remain marked as running while telemetry exporters
			// flush over the network. Shutdown still performs a full flush; here we let
			// the per-turn export finish in the background and log any failure.
			if (obs) { void obs.flush().catch(error => this.host.log.warn('[CoreAgent][agento11y] turn flush failed', error)); }
		}
	}

	private _stopForUserDecision(
		mission: CoreAgentMissionController,
		finish: (stopReason: CoreAgentHarnessStopReason, extra?: AgentResult, terminal?: CoreAgentMissionTerminalState) => ICoreAgentHarnessResult,
		progress: (parts: AgentProgress[]) => void,
		message?: string,
	): ICoreAgentHarnessResult {
		mission.complete(CoreAgentMissionTerminalState.BlockedUserInput);
		if (message) {
			progress([{ kind: 'markdownContent', content: { value: message } }]);
		}
		return finish(CoreAgentHarnessStopReason.BlockedUserInput, {}, mission.terminal);
	}

	private async _fallbackAskQuestions(
		request: AgentRequest,
		mission: CoreAgentMissionController,
		kind: 'stall' | 'window',
		countTokens: CountTokensCallback,
		token: CancellationToken,
		messages: AgentMessage[],
		beginUserQuestionWait: () => void,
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
			beginUserQuestionWait();
			const toolResult = await this.host.invokeTool({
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
			this.host.log.warn('[CoreAgent] fallback askQuestions failed', err);
			return 'unavailable';
		}
	}

	private _flag(override: boolean | undefined, key: string, defaultValue: boolean): boolean {
		if (override !== undefined) {
			return override;
		}
		try {
			const value = this.host.getFlag?.(key);
			return typeof value === 'boolean' ? value : defaultValue;
		} catch {
			return defaultValue;
		}
	}

	private async _countTokens(modelId: string, message: string | AgentMessage, token: CancellationToken): Promise<number> {
		const compute = this.host.countTokens;
		if (typeof compute === 'function') {
			try {
				return await compute(modelId, message, token);
			} catch {
				// Tests and some providers do not implement token counting.
			}
		}
		return estimateCoreAgentTokens(typeof message === 'string' ? message : JSON.stringify(message));
	}

	private _tripRepeatedToolFailureBreaker(
		failureTracker: CoreAgentRepeatedToolFailureTracker,
		toolName: string,
		parameters: Record<string, unknown>,
		errorText: string,
		messages: AgentMessage[],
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
			this.host.log.warn(`[CoreAgent][harness] circuit breaker tripped for ${toolName} after repeated failures`);
		}
		messages.push({
			role: ChatMessageRole.User,
			content: [{ type: 'text', value: nudge }],
		});
		return true;
	}

	private _collectResponsePart(
		part: ResponsePart,
		toolUses: ToolCallPart[],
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
