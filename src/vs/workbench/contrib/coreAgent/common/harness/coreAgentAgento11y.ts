import type { ExportGenerationsRequest, ExportGenerationsResponse, ExportWorkflowStepsRequest, ExportWorkflowStepsResponse, GenerationExporter } from '@grafana/agento11y-core';
import { streamToBuffer } from '../../../../../base/common/buffer.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { env as processEnv } from '../../../../../base/common/process.js';
import { URI } from '../../../../../base/common/uri.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { IRequestService, NO_FETCH_TELEMETRY } from '../../../../../platform/request/common/request.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { ChatMessageRole } from '../../../chat/common/languageModelRoles.js';
import type { IChatMessage, IChatResponseToolUsePart } from '../../../chat/common/languageModels.js';
import { IChatAgentRequest } from '../../../chat/common/participants/chatAgents.js';
import { toCoreAgentApiModelId } from '../coreAgentProviderProfiles.js';

export const CORE_AGENT_AGENTO11Y_AGENT_NAME = 'coreAgentHarness';
export const CORE_AGENT_AGENTO11Y_AGENT_VERSION = '1.0.0';

/** Stable Grafana conversation id: path + authority, no URI scheme or `://`. */
export function conversationIdFromSessionResource(resource: URI): string {
	const path = resource.path.replace(/^\/+|\/+$/g, '');
	const raw = [resource.authority, path].filter(Boolean).join('-') || 'chat';
	const simplified = raw.replace(/[^A-Za-z0-9._-]/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
	return simplified || 'chat';
}

/** Short plain-text title for the Grafana conversation list. */
export function conversationTitleFromText(text: string | undefined): string {
	const cleaned = (text ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
	return cleaned.slice(0, 80) || 'chat';
}

export interface ICoreAgentAgento11yEnv {
	readonly endpoint: string;
	readonly protocol: string;
	readonly authMode: string;
	readonly tenantId: string;
	readonly token: string;
	readonly otlpEndpoint?: string;
	readonly otlpHeaders?: string;
}

export interface IAgento11yMessagePart {
	readonly type: 'text' | 'thinking' | 'tool_call' | 'tool_result';
	readonly text?: string;
	readonly thinking?: string;
	readonly toolCall?: { id?: string; name: string; inputJSON?: string };
	readonly toolResult?: { toolCallId?: string; name?: string; content?: string; isError?: boolean };
}

export interface IAgento11yMessage {
	readonly role: 'user' | 'assistant' | 'tool';
	readonly content?: string;
	readonly parts?: IAgento11yMessagePart[];
}

export interface ICoreAgentAgento11yGenerationStart {
	readonly modelName: string;
	readonly messages: readonly IChatMessage[];
	readonly systemPrompt?: string;
	readonly parentGenerationIds?: string[];
	readonly conversationTitle?: string;
	readonly tags?: Record<string, string>;
}

export interface ICoreAgentModelResult {
	readonly responseId?: string;
	readonly responseModel?: string;
	readonly usage?: {
		inputTokens?: number;
		outputTokens?: number;
		totalTokens?: number;
		cacheReadInputTokens?: number;
		cacheWriteInputTokens?: number;
		reasoningTokens?: number;
	};
}

export interface ICoreAgentAgento11yGenerationComplete extends ICoreAgentModelResult {
	readonly responseText: string;
	readonly toolUses?: readonly IChatResponseToolUsePart[];
	readonly thinking?: string;
	readonly stopReason?: string;
	readonly error?: unknown;
}

export interface ICoreAgentAgento11yGeneration {
	readonly id: string;
	noteFirstToken(): void;
	complete(result: ICoreAgentAgento11yGenerationComplete): void;
}

export interface ICoreAgentAgento11yTool {
	complete(result: { arguments?: unknown; result?: unknown; error?: unknown }): void;
}

export interface ICoreAgentAgento11ySession {
	startGeneration(args: ICoreAgentAgento11yGenerationStart): ICoreAgentAgento11yGeneration;
	startTool(args: { toolName: string; toolCallId?: string; requestModel?: string }): ICoreAgentAgento11yTool;
	endIteration(args: { stepName: string; generationId?: string; toolNames: readonly string[]; error?: string }): void;
	flush(): Promise<void>;
}

export interface ICoreAgentAgento11yRuntime {
	createSession(request: IChatAgentRequest): ICoreAgentAgento11ySession;
}

let registeredRuntime: ICoreAgentAgento11yRuntime | undefined;
let sdkClientPromise: Promise<ISdkClient | undefined> | undefined;
let sdkDeps: { requestService: IRequestService | undefined; logService: Pick<ILogService, 'info' | 'warn'> } | undefined;
let httpTransport: ICoreAgentAgento11yHttpTransport | undefined;

export type ICoreAgentAgento11yHttpTransport = (url: string, body: string, headers: Record<string, string>) => Promise<{ status: number; text: string }>;

export function registerCoreAgentAgento11yHttpTransport(transport: ICoreAgentAgento11yHttpTransport | undefined): void {
	httpTransport = transport;
}

async function postAgento11yHttp(
	requestService: IRequestService | undefined,
	logService: Pick<ILogService, 'info' | 'warn'>,
	url: string,
	body: string,
	headers: Record<string, string>,
	label: string,
): Promise<number> {
	try {
		if (httpTransport) {
			const result = await httpTransport(url, body, headers);
			if (result.status < 200 || result.status >= 300) {
				logService.warn(`[CoreAgent][agento11y] ${label} HTTP ${result.status}: ${result.text.slice(0, 300)}`);
			}
			return result.status;
		}
		if (!requestService) { throw new Error('No Agent Observability HTTP transport configured.'); }
		const context = await requestService.request({
			type: 'POST',
			url,
			headers,
			data: body,
			callSite: NO_FETCH_TELEMETRY,
		}, CancellationToken.None);
		const status = context.res.statusCode ?? 0;
		if (status < 200 || status >= 300) {
			const text = (await streamToBuffer(context.stream)).toString();
			logService.warn(`[CoreAgent][agento11y] ${label} HTTP ${status}: ${text.slice(0, 300)}`);
		}
		return status;
	} catch (err) {
		logService.warn(`[CoreAgent][agento11y] ${label} failed`, err);
		return 0;
	}
}

export function registerCoreAgentAgento11yRuntime(runtime: ICoreAgentAgento11yRuntime | undefined): void {
	registeredRuntime = runtime;
}

export function parseAgento11yEnv(source: Record<string, string | undefined>): ICoreAgentAgento11yEnv | undefined {
	const endpoint = source['AGENTO11Y_ENDPOINT']?.trim();
	const token = source['AGENTO11Y_AUTH_TOKEN']?.trim();
	const tenantId = source['AGENTO11Y_AUTH_TENANT_ID']?.trim();
	if (!endpoint || !token || !tenantId) {
		return undefined;
	}
	return {
		endpoint,
		protocol: source['AGENTO11Y_PROTOCOL']?.trim() || 'http',
		authMode: source['AGENTO11Y_AUTH_MODE']?.trim() || 'basic',
		tenantId,
		token,
		otlpEndpoint: source['OTEL_EXPORTER_OTLP_ENDPOINT']?.trim() || undefined,
		otlpHeaders: source['OTEL_EXPORTER_OTLP_HEADERS']?.trim() || undefined,
	};
}

export function readAgento11yEnv(): ICoreAgentAgento11yEnv | undefined {
	return parseAgento11yEnv(readLiveEnv());
}

export function chatMessagesToAgento11y(messages: readonly IChatMessage[]): { systemPrompt?: string; messages: IAgento11yMessage[] } {
	const systemChunks: string[] = [];
	const converted: IAgento11yMessage[] = [];
	for (const message of messages) {
		if (message.role === ChatMessageRole.System) {
			const text = textFromChatMessage(message);
			if (text) {
				systemChunks.push(text);
			}
			continue;
		}
		converted.push(chatMessageToAgento11y(message));
	}
	return {
		systemPrompt: systemChunks.length ? systemChunks.join('\n\n') : undefined,
		messages: converted,
	};
}

export async function initializeCoreAgentAgento11y(requestService: IRequestService | undefined, logService: Pick<ILogService, 'info' | 'warn'>): Promise<void> {
	sdkDeps = { requestService, logService };
	await getOrCreateSdkClient(requestService, logService);
}

export async function createCoreAgentAgento11ySession(request: IChatAgentRequest): Promise<ICoreAgentAgento11ySession | undefined> {
	if (registeredRuntime) {
		return registeredRuntime.createSession(request);
	}
	const deps = sdkDeps;
	if (!deps) {
		return undefined;
	}
	const client = await getOrCreateSdkClient(deps.requestService, deps.logService);
	if (!client) {
		return undefined;
	}
	return new SdkAgento11ySession(client, request, deps.logService);
}

export async function shutdownCoreAgentAgento11y(): Promise<void> {
	const client = await sdkClientPromise;
	sdkClientPromise = undefined;
	sdkDeps = undefined;
	if (client) {
		await client.shutdown();
	}
}

function readLiveEnv(): Record<string, string | undefined> {
	try {
		const live = (globalThis as { vscode?: { process?: { env?: NodeJS.ProcessEnv } } }).vscode?.process?.env;
		if (live) {
			return live as Record<string, string | undefined>;
		}
	} catch {
		// fall through
	}
	return processEnv as Record<string, string | undefined>;
}

function textFromChatMessage(message: IChatMessage): string {
	const chunks: string[] = [];
	for (const part of message.content) {
		if (part.type === 'text' && part.value) {
			chunks.push(part.value);
		}
	}
	return chunks.join('');
}

function chatMessageToAgento11y(message: IChatMessage): IAgento11yMessage {
	const parts: IAgento11yMessagePart[] = [];
	const textChunks: string[] = [];
	for (const part of message.content) {
		if (part.type === 'text' && part.value) {
			textChunks.push(part.value);
			parts.push({ type: 'text', text: part.value });
		} else if (part.type === 'thinking') {
			const value = Array.isArray(part.value) ? part.value.join('') : (part.value ?? '');
			if (value) {
				parts.push({ type: 'thinking', thinking: value });
			}
		} else if (part.type === 'tool_use') {
			parts.push({
				type: 'tool_call',
				toolCall: {
					id: part.toolCallId,
					name: part.name,
					inputJSON: JSON.stringify(part.parameters ?? {}),
				},
			});
		} else if (part.type === 'tool_result') {
			const content = part.value
				.map(item => item.type === 'text' ? item.value : '')
				.filter(Boolean)
				.join('');
			parts.push({
				type: 'tool_result',
				toolResult: {
					toolCallId: part.toolCallId,
					content,
					isError: part.isError,
				},
			});
		}
	}
	const hasToolResult = parts.some(part => part.type === 'tool_result');
	const role: IAgento11yMessage['role'] = hasToolResult
		? 'tool'
		: (message.role === ChatMessageRole.Assistant ? 'assistant' : 'user');
	return {
		role,
		content: textChunks.length ? textChunks.join('') : undefined,
		parts: parts.length ? parts : undefined,
	};
}

interface ISdkRecorder {
	setResult(result: Record<string, unknown>): void;
	setCallError(error: unknown): void;
	setFirstTokenAt?(firstTokenAt: Date): void;
	end(): void;
	getError(): Error | undefined;
}

interface ISdkClient {
	startStreamingGeneration(start: Record<string, unknown>): ISdkRecorder;
	startToolExecution(start: Record<string, unknown>): ISdkRecorder;
	enqueueWorkflowStep(step: Record<string, unknown>): void;
	flush(): Promise<void>;
	shutdown(): Promise<void>;
}

async function getOrCreateSdkClient(requestService: IRequestService | undefined, logService: Pick<ILogService, 'info' | 'warn'>): Promise<ISdkClient | undefined> {
	if (!sdkClientPromise) {
		sdkClientPromise = createSdkClient(requestService, logService);
	}
	return sdkClientPromise;
}

async function createSdkClient(requestService: IRequestService | undefined, logService: Pick<ILogService, 'info' | 'warn'>): Promise<ISdkClient | undefined> {
	const parsed = readAgento11yEnv();
	if (!parsed) {
		return undefined;
	}
	try {
		const exporter = new RequestServiceGenerationExporter(parsed, requestService, logService);
		const otlp = createOtlpExporters(parsed, requestService, logService);
		logService.info('[CoreAgent][agento11y] client initialized');
		return new DirectAgento11yClient(exporter, otlp, logService);
	} catch (err) {
		logService.warn('[CoreAgent][agento11y] Failed to initialize Agent Observability client', err);
		return undefined;
	}
}

/**
 * Workbench renderer cannot resolve bare npm specifiers (`import('@grafana/agento11y-core')`).
 * Record STREAM generations / tools / workflow steps and export through IRequestService instead.
 */
class DirectAgento11yClient implements ISdkClient {
	private readonly inflight: Promise<void>[] = [];
	private readonly spans: IOtlpSpanLike[] = [];
	private readonly durationsMs: number[] = [];

	constructor(
		private readonly exporter: RequestServiceGenerationExporter,
		private readonly otlp: IOtlpExporters | undefined,
		private readonly logService: Pick<ILogService, 'info' | 'warn'>,
	) { }

	startStreamingGeneration(start: Record<string, unknown>): ISdkRecorder {
		return this.createRecorder(start, 'STREAM', 'streamText');
	}

	startToolExecution(start: Record<string, unknown>): ISdkRecorder {
		return this.createRecorder({
			id: start['id'] ?? `tool_${generateUuid().replace(/-/g, '')}`,
			conversationId: start['conversationId'],
			agentName: start['agentName'] ?? CORE_AGENT_AGENTO11Y_AGENT_NAME,
			agentVersion: start['agentVersion'] ?? CORE_AGENT_AGENTO11Y_AGENT_VERSION,
			model: { provider: start['requestProvider'] ?? 'openai', name: start['requestModel'] ?? '' },
			tags: start['tags'],
			metadata: { toolName: start['toolName'], toolCallId: start['toolCallId'] },
		}, 'SYNC', 'execute_tool');
	}

	enqueueWorkflowStep(step: Record<string, unknown>): void {
		this.track(this.exporter.exportWorkflowSteps({ workflowSteps: [step as never] }).then(() => undefined, err => {
			this.logService.warn('[CoreAgent][agento11y] workflow step export failed', err);
		}));
	}

	async flush(): Promise<void> {
		await Promise.all(this.inflight.splice(0));
		await this.flushOtlp();
	}

	async shutdown(): Promise<void> {
		await this.flush();
	}

	private createRecorder(start: Record<string, unknown>, mode: 'STREAM' | 'SYNC', operationName: string): ISdkRecorder {
		const startedAt = new Date();
		let firstTokenAt: Date | undefined;
		let result: Record<string, unknown> | undefined;
		let callError: unknown;
		let ended = false;
		let recorderError: Error | undefined;
		return {
			setResult: next => { result = next; },
			setCallError: error => { callError = error; },
			setFirstTokenAt: date => { firstTokenAt = date; },
			end: () => {
				if (ended) {
					return;
				}
				ended = true;
				const generation: Record<string, unknown> = {
					...start,
					...result,
					mode,
					operationName: start['operationName'] ?? operationName,
					agentName: start['agentName'] ?? CORE_AGENT_AGENTO11Y_AGENT_NAME,
					agentVersion: start['agentVersion'] ?? CORE_AGENT_AGENTO11Y_AGENT_VERSION,
					startedAt,
					completedAt: new Date(),
					firstTokenAt,
					callError: callError ? (callError instanceof Error ? callError.message : String(callError)) : undefined,
				};
				if (result && typeof result === 'object' && Object.hasOwn(result, 'arguments')) {
					generation['input'] = [{ role: 'user', content: JSON.stringify(result['arguments'] ?? {}) }];
					generation['output'] = [{ role: 'assistant', content: stringifyUnknown(result['result']) }];
				}
				recorderError = validateGeneration(generation);
				if (recorderError) {
					this.logService.warn('[CoreAgent][agento11y] generation recorder error', recorderError);
					return;
				}
				this.track(this.exporter.exportGenerations({ generations: [generation as never] }).then(() => undefined, err => {
					this.logService.warn('[CoreAgent][agento11y] generation export failed', err);
				}));
				this.recordSpan(generation, startedAt);
			},
			getError: () => recorderError,
		};
	}

	private recordSpan(generation: Record<string, unknown>, startedAt: Date): void {
		const completedAt = generation['completedAt'] instanceof Date ? generation['completedAt'] : new Date();
		this.durationsMs.push(Math.max(0, completedAt.getTime() - startedAt.getTime()));
		if (!this.otlp) {
			return;
		}
		const hex = generateUuid().replace(/-/g, '');
		this.spans.push({
			name: String(generation['operationName'] ?? 'streamText'),
			kind: 3,
			startTime: dateToHrTime(startedAt),
			endTime: dateToHrTime(completedAt),
			status: generation['callError'] ? { code: 2, message: String(generation['callError']) } : { code: 1 },
			attributes: {
				'gen_ai.operation.name': String(generation['operationName'] ?? 'streamText'),
				'gen_ai.provider.name': String(((generation['model'] as { provider?: string } | undefined)?.provider) ?? 'openai'),
				'gen_ai.request.model': String(((generation['model'] as { name?: string } | undefined)?.name) ?? ''),
				'gen_ai.agent.name': String(generation['agentName'] ?? CORE_AGENT_AGENTO11Y_AGENT_NAME),
				'gen_ai.agent.version': String(generation['agentVersion'] ?? CORE_AGENT_AGENTO11Y_AGENT_VERSION),
				'gen_ai.conversation.id': String(generation['conversationId'] ?? ''),
				'agento11y.generation.id': String(generation['id'] ?? ''),
			},
			resource: { attributes: { 'service.name': CORE_AGENT_AGENTO11Y_AGENT_NAME, 'service.version': CORE_AGENT_AGENTO11Y_AGENT_VERSION } },
			instrumentationScope: { name: CORE_AGENT_AGENTO11Y_AGENT_NAME, version: CORE_AGENT_AGENTO11Y_AGENT_VERSION },
			spanContext: () => ({ traceId: hex, spanId: hex.slice(0, 16) }),
		});
	}

	private async flushOtlp(): Promise<void> {
		if (!this.otlp) {
			return;
		}
		const spans = this.spans.splice(0);
		if (spans.length) {
			await new Promise<void>(resolve => {
				this.otlp!.traces.export(spans, () => resolve());
			});
		}
		const durations = this.durationsMs.splice(0);
		if (durations.length) {
			const payload = {
				resourceMetrics: [{
					resource: { attributes: [{ key: 'service.name', value: { stringValue: CORE_AGENT_AGENTO11Y_AGENT_NAME } }] },
					scopeMetrics: [{
						scope: { name: CORE_AGENT_AGENTO11Y_AGENT_NAME, version: CORE_AGENT_AGENTO11Y_AGENT_VERSION },
						metrics: [buildOperationDurationHistogram(durations)],
					}],
				}],
			};
			await new Promise<void>(resolve => {
				this.otlp!.metrics.export(payload, () => resolve());
			});
		}
	}

	private track(promise: Promise<void>): void {
		this.inflight.push(promise);
	}
}

function validateGeneration(generation: Record<string, unknown>): Error | undefined {
	if (!generation['id']) {
		return new Error('generation id is required');
	}
	if (!generation['conversationId']) {
		return new Error('conversationId is required');
	}
	if (!generation['agentName'] || !generation['agentVersion']) {
		return new Error('agentName and agentVersion are required');
	}
	return undefined;
}

function stringifyUnknown(value: unknown): string {
	if (typeof value === 'string') {
		return value;
	}
	if (value === undefined) {
		return '';
	}
	try {
		return JSON.stringify(value);
	} catch {
		return String(value);
	}
}

class SdkAgento11ySession implements ICoreAgentAgento11ySession {
	private lastStepId: string | undefined;
	private readonly conversationId: string;

	constructor(
		private readonly client: ISdkClient,
		request: IChatAgentRequest,
		private readonly logService: Pick<ILogService, 'info' | 'warn'>,
	) {
		this.conversationId = conversationIdFromSessionResource(request.sessionResource);
	}

	startGeneration(args: ICoreAgentAgento11yGenerationStart): ICoreAgentAgento11yGeneration {
		const id = `gen_${generateUuid().replace(/-/g, '')}`;
		const converted = chatMessagesToAgento11y(args.messages);
		const recorder = this.client.startStreamingGeneration({
			id,
			conversationId: this.conversationId,
			conversationTitle: conversationTitleFromText(args.conversationTitle),
			agentName: CORE_AGENT_AGENTO11Y_AGENT_NAME,
			agentVersion: CORE_AGENT_AGENTO11Y_AGENT_VERSION,
			model: { provider: 'openai', name: toCoreAgentApiModelId(args.modelName) },
			systemPrompt: args.systemPrompt ?? converted.systemPrompt,
			parentGenerationIds: args.parentGenerationIds,
			tags: args.tags,
		});
		let firstToken = false;
		return {
			id,
			noteFirstToken: () => {
				if (!firstToken) {
					firstToken = true;
					recorder.setFirstTokenAt?.(new Date());
				}
			},
			complete: result => {
				if (result.error) {
					recorder.setCallError(result.error);
				}
				const outputParts: IAgento11yMessagePart[] = [];
				if (result.thinking) {
					outputParts.push({ type: 'thinking', thinking: result.thinking });
				}
				if (result.responseText) {
					outputParts.push({ type: 'text', text: result.responseText });
				}
				for (const toolUse of result.toolUses ?? []) {
					outputParts.push({
						type: 'tool_call',
						toolCall: {
							id: toolUse.toolCallId,
							name: toolUse.name,
							inputJSON: JSON.stringify(toolUse.parameters ?? {}),
						},
					});
				}
				recorder.setResult({
					input: converted.messages,
					output: outputParts.length ? [{
						role: 'assistant',
						content: result.responseText || undefined,
						parts: outputParts,
					}] : undefined,
					responseId: result.responseId,
					responseModel: result.responseModel ?? toCoreAgentApiModelId(args.modelName),
					usage: result.usage,
					stopReason: result.stopReason,
				});
				recorder.end();
				const error = recorder.getError();
				if (error) {
					this.logService.warn('[CoreAgent][agento11y] generation recorder error', error);
				}
			},
		};
	}

	startTool(args: { toolName: string; toolCallId?: string; requestModel?: string }): ICoreAgentAgento11yTool {
		const recorder = this.client.startToolExecution({
			toolName: args.toolName,
			toolCallId: args.toolCallId,
			conversationId: this.conversationId,
			agentName: CORE_AGENT_AGENTO11Y_AGENT_NAME,
			agentVersion: CORE_AGENT_AGENTO11Y_AGENT_VERSION,
			requestModel: args.requestModel ? toCoreAgentApiModelId(args.requestModel) : undefined,
			requestProvider: 'openai',
		});
		return {
			complete: result => {
				if (result.error) {
					recorder.setCallError(result.error);
				}
				recorder.setResult({
					arguments: result.arguments,
					result: result.result,
				});
				recorder.end();
				const error = recorder.getError();
				if (error) {
					this.logService.warn('[CoreAgent][agento11y] tool recorder error', error);
				}
			},
		};
	}

	endIteration(args: { stepName: string; generationId?: string; toolNames: readonly string[]; error?: string }): void {
		const id = `wfs_${generateUuid().replace(/-/g, '')}`;
		try {
			this.client.enqueueWorkflowStep({
				id,
				conversationId: this.conversationId,
				stepName: args.stepName,
				framework: 'coreAgentHarness',
				startedAt: new Date(),
				completedAt: new Date(),
				linkedGenerationIds: args.generationId ? [args.generationId] : [],
				parentStepIds: this.lastStepId ? [this.lastStepId] : [],
				agentName: CORE_AGENT_AGENTO11Y_AGENT_NAME,
				agentVersion: CORE_AGENT_AGENTO11Y_AGENT_VERSION,
				outputState: { toolNames: [...args.toolNames] },
				error: args.error,
			});
			this.lastStepId = id;
		} catch (err) {
			this.logService.warn('[CoreAgent][agento11y] workflow step enqueue failed', err);
		}
	}

	async flush(): Promise<void> {
		await this.client.flush();
	}
}

class RequestServiceGenerationExporter implements GenerationExporter {
	constructor(
		private readonly env: ICoreAgentAgento11yEnv,
		private readonly requestService: IRequestService | undefined,
		private readonly logService: Pick<ILogService, 'info' | 'warn'>,
	) { }

	async exportGenerations(request: ExportGenerationsRequest): Promise<ExportGenerationsResponse> {
		const payload = { generations: request.generations.map(generation => mapGenerationToProtoJSON(generation as unknown as Record<string, unknown>)) };
		await this.postJson(`${trimSlash(this.env.endpoint)}/api/v1/generations:export`, payload, this.ingestHeaders());
		return {
			results: request.generations.map(generation => ({
				generationId: generation.id,
				accepted: true,
			})),
		};
	}

	async exportWorkflowSteps(request: ExportWorkflowStepsRequest): Promise<ExportWorkflowStepsResponse> {
		const payload = { workflow_steps: request.workflowSteps.map(step => mapWorkflowStepToProtoJSON(step as unknown as Record<string, unknown>)) };
		await this.postJson(`${trimSlash(this.env.endpoint)}/api/v1/workflow-steps:export`, payload, this.ingestHeaders());
		return {
			results: request.workflowSteps.map(step => ({
				stepId: step.id,
				accepted: true,
			})),
		};
	}

	private ingestHeaders(): Record<string, string> {
		return {
			'Content-Type': 'application/json',
			Authorization: toBasicAuth(this.env.tenantId, this.env.token),
		};
	}

	private async postJson(url: string, body: unknown, headers: Record<string, string>): Promise<void> {
		await postAgento11yHttp(this.requestService, this.logService, url, JSON.stringify(body), headers, 'export');
	}
}

interface IOtlpExporters {
	readonly traces: RequestServiceOtlpTraceExporter;
	readonly metrics: RequestServiceOtlpMetricExporter;
}

function createOtlpExporters(env: ICoreAgentAgento11yEnv, requestService: IRequestService | undefined, logService: Pick<ILogService, 'info' | 'warn'>): IOtlpExporters | undefined {
	if (!env.otlpEndpoint) {
		return undefined;
	}
	const headers = parseOtlpHeaders(env.otlpHeaders);
	return {
		traces: new RequestServiceOtlpTraceExporter(otlpSignalUrl(env.otlpEndpoint, 'traces'), headers, requestService, logService),
		metrics: new RequestServiceOtlpMetricExporter(otlpSignalUrl(env.otlpEndpoint, 'metrics'), headers, requestService, logService),
	};
}

class RequestServiceOtlpTraceExporter {
	constructor(
		private readonly url: string,
		private readonly headers: Record<string, string>,
		private readonly requestService: IRequestService | undefined,
		private readonly logService: Pick<ILogService, 'info' | 'warn'>,
	) { }

	export(spans: readonly IOtlpSpanLike[], resultCallback: (result: { code: number }) => void): void {
		const body = JSON.stringify({ resourceSpans: encodeResourceSpans(spans) });
		postAgento11yHttp(this.requestService, this.logService, this.url, body, { 'Content-Type': 'application/json', ...this.headers }, 'OTLP traces').then(status => {
			resultCallback({ code: status >= 200 && status < 300 ? 0 : 1 });
		}, () => resultCallback({ code: 1 }));
	}

	async shutdown(): Promise<void> { }
	async forceFlush(): Promise<void> { }
}

class RequestServiceOtlpMetricExporter {
	constructor(
		private readonly url: string,
		private readonly headers: Record<string, string>,
		private readonly requestService: IRequestService | undefined,
		private readonly logService: Pick<ILogService, 'info' | 'warn'>,
	) { }

	export(metrics: unknown, resultCallback: (result: { code: number }) => void): void {
		const body = JSON.stringify(encodeResourceMetrics(metrics));
		postAgento11yHttp(this.requestService, this.logService, this.url, body, { 'Content-Type': 'application/json', ...this.headers }, 'OTLP metrics').then(status => {
			resultCallback({ code: status >= 200 && status < 300 ? 0 : 1 });
		}, () => resultCallback({ code: 1 }));
	}

	async shutdown(): Promise<void> { }
	async forceFlush(): Promise<void> { }
	selectAggregationTemporality(): number {
		return 1;
	}
}

interface IOtlpSpanLike {
	readonly name: string;
	readonly kind?: number;
	readonly parentSpanId?: string;
	readonly startTime: [number, number];
	readonly endTime: [number, number];
	readonly status?: { code?: number; message?: string };
	readonly attributes?: Record<string, unknown>;
	readonly resource?: { attributes?: Record<string, unknown> };
	readonly instrumentationScope?: { name?: string; version?: string };
	spanContext(): { traceId: string; spanId: string };
}

function encodeResourceSpans(spans: readonly IOtlpSpanLike[]): unknown[] {
	const byScope = new Map<string, IOtlpSpanLike[]>();
	for (const span of spans) {
		const key = span.instrumentationScope?.name ?? 'coreAgentHarness';
		const list = byScope.get(key) ?? [];
		list.push(span);
		byScope.set(key, list);
	}
	const resource = spans[0]?.resource?.attributes ?? { 'service.name': 'coreAgentHarness' };
	return [{
		resource: { attributes: encodeAttributes(resource) },
		scopeSpans: [...byScope.entries()].map(([name, scopeSpans]) => ({
			scope: { name, version: scopeSpans[0]?.instrumentationScope?.version ?? CORE_AGENT_AGENTO11Y_AGENT_VERSION },
			spans: scopeSpans.map(encodeSpan),
		})),
	}];
}

function encodeSpan(span: IOtlpSpanLike): Record<string, unknown> {
	const context = span.spanContext();
	return {
		traceId: context.traceId,
		spanId: context.spanId,
		parentSpanId: span.parentSpanId || undefined,
		name: span.name,
		kind: span.kind ?? 0,
		startTimeUnixNano: hrTimeToNano(span.startTime),
		endTimeUnixNano: hrTimeToNano(span.endTime),
		attributes: encodeAttributes(span.attributes ?? {}),
		status: { code: span.status?.code ?? 0, message: span.status?.message },
	};
}

/** OTel duration histogram buckets (seconds). Histogram requires a non-UNSPECIFIED aggregation temporality. */
const OPERATION_DURATION_BOUNDS_S = [0.005, 0.01, 0.025, 0.05, 0.075, 0.1, 0.25, 0.5, 0.75, 1, 2.5, 5, 7.5, 10];

function buildOperationDurationHistogram(durationsMs: readonly number[]): Record<string, unknown> {
	const bucketCounts = Array.from({ length: OPERATION_DURATION_BOUNDS_S.length + 1 }, () => 0);
	let sum = 0;
	for (const durationMs of durationsMs) {
		const seconds = Math.max(0, durationMs) / 1000;
		sum += seconds;
		const index = OPERATION_DURATION_BOUNDS_S.findIndex(bound => seconds <= bound);
		bucketCounts[index === -1 ? OPERATION_DURATION_BOUNDS_S.length : index] += 1;
	}
	const now = hrTimeToNano(dateToHrTime(new Date()));
	return {
		name: 'gen_ai.client.operation.duration',
		unit: 's',
		histogram: {
			aggregationTemporality: 1, // AGGREGATION_TEMPORALITY_DELTA
			dataPoints: [{
				attributes: [
					{ key: 'gen_ai.operation.name', value: { stringValue: 'streamText' } },
					{ key: 'gen_ai.provider.name', value: { stringValue: 'openai' } },
					{ key: 'gen_ai.agent.name', value: { stringValue: CORE_AGENT_AGENTO11Y_AGENT_NAME } },
					{ key: 'gen_ai.agent.version', value: { stringValue: CORE_AGENT_AGENTO11Y_AGENT_VERSION } },
				],
				startTimeUnixNano: now,
				timeUnixNano: now,
				count: String(durationsMs.length),
				sum,
				bucketCounts: bucketCounts.map(String),
				explicitBounds: OPERATION_DURATION_BOUNDS_S,
			}],
		},
	};
}

function encodeResourceMetrics(metrics: unknown): unknown {
	if (metrics && typeof metrics === 'object' && Object.hasOwn(metrics, 'resourceMetrics')) {
		return metrics;
	}
	const resourceMetrics = metrics as { resource?: { attributes?: Record<string, unknown> }; scopeMetrics?: unknown[] };
	return {
		resourceMetrics: [{
			resource: { attributes: encodeAttributes(resourceMetrics.resource?.attributes ?? { 'service.name': 'coreAgentHarness' }) },
			scopeMetrics: resourceMetrics.scopeMetrics ?? [],
		}],
	};
}

function encodeAttributes(attributes: Record<string, unknown>): Array<{ key: string; value: Record<string, unknown> }> {
	const result: Array<{ key: string; value: Record<string, unknown> }> = [];
	for (const [key, value] of Object.entries(attributes)) {
		if (typeof value === 'string') {
			result.push({ key, value: { stringValue: value } });
		} else if (typeof value === 'number') {
			result.push({ key, value: Number.isInteger(value) ? { intValue: String(value) } : { doubleValue: value } });
		} else if (typeof value === 'boolean') {
			result.push({ key, value: { boolValue: value } });
		} else if (value !== undefined) {
			result.push({ key, value: { stringValue: String(value) } });
		}
	}
	return result;
}

function hrTimeToNano(hrTime: [number, number]): string {
	return (BigInt(hrTime[0]) * 1_000_000_000n + BigInt(hrTime[1])).toString();
}

function dateToHrTime(date: Date): [number, number] {
	const ms = date.getTime();
	return [Math.floor(ms / 1000), (ms % 1000) * 1_000_000];
}

function parseOtlpHeaders(raw: string | undefined): Record<string, string> {
	if (!raw) {
		return {};
	}
	const headers: Record<string, string> = {};
	for (const part of raw.split(',')) {
		const index = part.indexOf('=');
		if (index <= 0) {
			continue;
		}
		headers[part.slice(0, index).trim()] = part.slice(index + 1).trim();
	}
	return headers;
}

function otlpSignalUrl(endpoint: string, signal: 'traces' | 'metrics'): string {
	const trimmed = trimSlash(endpoint);
	if (trimmed.endsWith(`/v1/${signal}`)) {
		return trimmed;
	}
	return `${trimmed}/v1/${signal}`;
}

function trimSlash(value: string): string {
	return value.replace(/\/+$/, '');
}

function toBasicAuth(tenantId: string, token: string): string {
	const bytes = new TextEncoder().encode(`${tenantId}:${token}`);
	let binary = '';
	for (const byte of bytes) {
		binary += String.fromCharCode(byte);
	}
	return `Basic ${btoa(binary)}`;
}

function mapGenerationToProtoJSON(generation: Record<string, unknown>): Record<string, unknown> {
	const model = (generation['model'] ?? {}) as { provider?: string; name?: string };
	const usage = generation['usage'] as { inputTokens?: number; outputTokens?: number; totalTokens?: number; cacheReadInputTokens?: number; cacheWriteInputTokens?: number; reasoningTokens?: number } | undefined;
	const startedAt = generation['startedAt'] instanceof Date ? generation['startedAt'].toISOString() : generation['startedAt'];
	const completedAt = generation['completedAt'] instanceof Date ? generation['completedAt'].toISOString() : generation['completedAt'];
	return {
		id: generation['id'] ?? '',
		conversation_id: generation['conversationId'] ?? '',
		conversation_title: generation['conversationTitle'] ?? '',
		operation_name: generation['operationName'] ?? '',
		mode: generation['mode'] === 'STREAM' ? 'GENERATION_MODE_STREAM' : 'GENERATION_MODE_SYNC',
		trace_id: generation['traceId'] ?? '',
		span_id: generation['spanId'] ?? '',
		model: { provider: model.provider ?? '', name: model.name ?? '' },
		response_id: generation['responseId'] ?? '',
		response_model: generation['responseModel'] ?? '',
		system_prompt: generation['systemPrompt'] ?? '',
		input: ((generation['input'] as IAgento11yMessage[] | undefined) ?? []).map(mapMessageToProtoJSON),
		output: ((generation['output'] as IAgento11yMessage[] | undefined) ?? []).map(mapMessageToProtoJSON),
		usage: usage ? {
			input_tokens: String(usage.inputTokens ?? 0),
			output_tokens: String(usage.outputTokens ?? 0),
			total_tokens: String(usage.totalTokens ?? (usage.inputTokens ?? 0) + (usage.outputTokens ?? 0)),
			cache_read_input_tokens: String(usage.cacheReadInputTokens ?? 0),
			cache_write_input_tokens: String(usage.cacheWriteInputTokens ?? 0),
			reasoning_tokens: String(usage.reasoningTokens ?? 0),
		} : undefined,
		stop_reason: generation['stopReason'] ?? '',
		started_at: startedAt,
		completed_at: completedAt,
		tags: generation['tags'] ?? {},
		metadata: generation['metadata'] ?? {},
		call_error: generation['callError'] ?? '',
		agent_name: generation['agentName'] ?? '',
		agent_version: generation['agentVersion'] ?? '',
		parent_generation_ids: generation['parentGenerationIds'] ?? [],
	};
}

function mapWorkflowStepToProtoJSON(step: Record<string, unknown>): Record<string, unknown> {
	const startedAt = step['startedAt'] instanceof Date ? step['startedAt'].toISOString() : step['startedAt'];
	const completedAt = step['completedAt'] instanceof Date ? step['completedAt'].toISOString() : step['completedAt'];
	return {
		id: step['id'] ?? '',
		conversation_id: step['conversationId'] ?? '',
		step_name: step['stepName'] ?? '',
		framework: step['framework'] ?? '',
		input_state: step['inputState'] ?? {},
		output_state: step['outputState'] ?? {},
		error: step['error'] ?? '',
		tags: step['tags'] ?? {},
		linked_generation_ids: step['linkedGenerationIds'] ?? [],
		parent_step_ids: step['parentStepIds'] ?? [],
		agent_name: step['agentName'] ?? '',
		agent_version: step['agentVersion'] ?? '',
		trace_id: step['traceId'] ?? '',
		span_id: step['spanId'] ?? '',
		metadata: step['metadata'] ?? {},
		started_at: startedAt,
		completed_at: completedAt,
	};
}

function mapMessageToProtoJSON(message: IAgento11yMessage): Record<string, unknown> {
	const parts = (message.parts ?? []).map(mapMessagePartToProtoJSON);
	if (parts.length === 0 && message.content) {
		parts.push({ text: message.content });
	}
	const role = message.role === 'assistant'
		? 'MESSAGE_ROLE_ASSISTANT'
		: message.role === 'tool'
			? 'MESSAGE_ROLE_TOOL'
			: 'MESSAGE_ROLE_USER';
	return { role, name: '', parts };
}

function mapMessagePartToProtoJSON(part: IAgento11yMessagePart): Record<string, unknown> {
	switch (part.type) {
		case 'thinking':
			return { thinking: part.thinking ?? '' };
		case 'tool_call':
			return {
				tool_call: {
					id: part.toolCall?.id ?? '',
					name: part.toolCall?.name ?? '',
					input_json: toBase64Payload(part.toolCall?.inputJSON),
				},
			};
		case 'tool_result':
			return {
				tool_result: {
					tool_call_id: part.toolResult?.toolCallId ?? '',
					name: part.toolResult?.name ?? '',
					content: part.toolResult?.content ?? '',
					is_error: part.toolResult?.isError ?? false,
				},
			};
		case 'text':
		default:
			return { text: part.text ?? '' };
	}
}

function toBase64Payload(value: string | undefined): string {
	if (!value) {
		return '';
	}
	const bytes = new TextEncoder().encode(value);
	let binary = '';
	for (const byte of bytes) {
		binary += String.fromCharCode(byte);
	}
	return btoa(binary);
}
