/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Emitter } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { IRequestService } from '../../../../platform/request/common/request.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { nullExtensionDescription } from '../../../services/extensions/common/extensions.js';
import {
	IChatMessage,
	ILanguageModelChatMetadataAndIdentifier,
	ILanguageModelChatProvider,
	ILanguageModelChatRequestOptions,
	ILanguageModelChatResponse,
} from '../../chat/common/languageModels.js';
import { ChatAgentLocation } from '../../chat/common/constants.js';
import { CORE_AGENT_VENDOR } from '../common/coreAgentConstants.js';
import {
	authorizationHeader,
	buildChatCompletionsRequestBody,
	createLanguageModelResponseFromText,
	createStreamingSseLanguageModelResponse,
	extractTextFromChatCompletionJson,
	extractTextFromSseDataLine,
	foldStreamingTextChunks,
	readRequestBodyAsText,
	toOpenAiMessages,
} from './openAiChatCompletions.js';
import { CORE_AGENT_DEFAULT_MODEL_ID, isCustomLlmDebugEnabled, readCustomLlmEnv } from '../../../services/chat/common/coreAgentMode.js';

export class CoreAgentLmProvider extends Disposable implements ILanguageModelChatProvider {

	private readonly _onDidChange = this._register(new Emitter<void>());
	readonly onDidChange = this._onDidChange.event;

	private _streamDebugLog(message: string): void {
		this._logService.info(message);
	}

	private _debugLog(message: string): void {
		if (isCustomLlmDebugEnabled()) {
			this._streamDebugLog(message);
		}
	}

	private _formatResponseHeaders(headers: Record<string, string | string[] | undefined>): string {
		const contentType = headers['content-type'];
		const transferEncoding = headers['transfer-encoding'];
		const parts = [
			typeof contentType === 'string' ? `content-type=${contentType}` : undefined,
			typeof transferEncoding === 'string' ? `transfer-encoding=${transferEncoding}` : undefined,
		].filter(Boolean);
		return parts.length > 0 ? parts.join(' ') : '(no streaming headers)';
	}

	constructor(
		@IRequestService private readonly _requestService: IRequestService,
		@ILogService private readonly _logService: ILogService,
	) {
		super();
	}

	async provideLanguageModelChatInfo(_options: unknown, _token: CancellationToken): Promise<ILanguageModelChatMetadataAndIdentifier[]> {
		const modelId = CORE_AGENT_DEFAULT_MODEL_ID;
		const identifier = `${CORE_AGENT_VENDOR}/${modelId}`;
		return [{
			identifier,
			metadata: {
				extension: nullExtensionDescription.identifier,
				name: localize('coreAgent.modelName', 'Core Agent Model'),
				id: modelId,
				vendor: CORE_AGENT_VENDOR,
				version: '1.0.0',
				family: modelId,
				maxInputTokens: 128_000,
				maxOutputTokens: 16_384,
				isDefaultForLocation: { [ChatAgentLocation.Chat]: true },
				isUserSelectable: true,
				capabilities: {
					vision: false,
					toolCalling: false,
					agentMode: false,
				},
			},
		}];
	}

	async sendChatRequest(modelId: string, messages: IChatMessage[], _from: unknown, _options: ILanguageModelChatRequestOptions, token: CancellationToken): Promise<ILanguageModelChatResponse> {
		const { url, token: apiToken } = readCustomLlmEnv();
		if (!url || !apiToken) {
			throw new Error(localize('coreAgent.missingCredentials', 'Core Agent requires CUSTOM_LLM_URL and CUSTOM_LLM_TOKEN.'));
		}

		const openAiMessages = toOpenAiMessages(messages);
		if (openAiMessages.length === 0) {
			openAiMessages.push({ role: 'user', content: '' });
		}

		const apiModelId = modelId.includes('/') ? modelId.slice(modelId.indexOf('/') + 1) : (modelId || CORE_AGENT_DEFAULT_MODEL_ID);

		const tryStream = async (stream: boolean): Promise<ILanguageModelChatResponse> => {
			const body = buildChatCompletionsRequestBody(apiModelId, openAiMessages, stream);
			this._debugLog(`[CoreAgent][stream] POST ${url} stream=${stream} model=${apiModelId}`);
			const context = await this._requestService.request({
				type: 'POST',
				url,
				headers: authorizationHeader(apiToken),
				data: body,
				callSite: 'CoreAgentLmProvider.sendChatRequest',
			}, token);

			if (token.isCancellationRequested) {
				return createLanguageModelResponseFromText('');
			}

			const status = context.res.statusCode ?? 0;
			this._debugLog(
				`[CoreAgent][stream] HTTP ${status} ${this._formatResponseHeaders(context.res.headers)}`,
			);
			if (status < 200 || status >= 300) {
				const errorBody = await readRequestBodyAsText(context, token);
				this._logService.error(`[CoreAgent] HTTP ${status}: ${errorBody.slice(0, 500)}`);
				throw new Error(localize('coreAgent.httpError', 'Core Agent request failed with HTTP {0}.', String(status)));
			}

			if (stream) {
				return createStreamingSseLanguageModelResponse(
					context.stream,
					token,
					isCustomLlmDebugEnabled() ? msg => this._streamDebugLog(msg) : undefined,
				);
			}

			const textBody = await readRequestBodyAsText(context, token);
			this._debugLog(
				`[CoreAgent][stream] non-stream body bytes=${textBody.length} `
				+ `looksLikeSse=${textBody.includes('data:')} preview=${JSON.stringify(textBody.slice(0, 160))}`,
			);
			if (textBody.includes('data:')) {
				return this._responseFromSseBody(textBody);
			}
			const text = extractTextFromChatCompletionJson(textBody);
			return createLanguageModelResponseFromText(text);
		};

		try {
			return await tryStream(true);
		} catch (err) {
			this._logService.warn('[CoreAgent] streaming request failed, retrying without stream', err);
			this._debugLog(`[CoreAgent][stream] streaming request failed, retrying with stream=false: ${err instanceof Error ? err.message : String(err)}`);
			return await tryStream(false);
		}
	}

	private _responseFromSseBody(body: string): ILanguageModelChatResponse {
		const pieces: string[] = [];
		for (const line of body.split('\n')) {
			const trimmed = line.trim();
			if (!trimmed.startsWith('data:')) {
				continue;
			}
			const data = trimmed.slice('data:'.length).trim();
			const piece = extractTextFromSseDataLine(data);
			if (piece) {
				pieces.push(piece);
			}
		}
		return createLanguageModelResponseFromText(foldStreamingTextChunks(pieces));
	}

	async provideTokenCount(_modelId: string, message: string | IChatMessage, _token: CancellationToken): Promise<number> {
		const text = typeof message === 'string'
			? message
			: message.content.filter((p): p is { type: 'text'; value: string } => p.type === 'text').map(p => p.value).join('');
		return Math.ceil(text.length / 4);
	}

	notifyModelsChanged(): void {
		this._onDidChange.fire();
	}
}
