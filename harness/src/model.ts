/* Copyright (c) 2026 Agni. Licensed under the GNU Affero General Public License v3.0. */
import { CancellationToken, AgentMessage, ResponsePart } from './contracts.js';
import { readAgniModelEnv, validateCoreAgentEndpoint } from './environment.js';
import { CORE_AGENT_DEFAULT_PROVIDER_ORDER, resolveCoreAgentRequestProfile } from './coreAgentProviderProfiles.js';
import { applySseToolCallsFromDataLine, authorizationHeader, buildChatCompletionsRequestBody, extractPartsFromChatCompletionJson, extractPartsFromSseDataLine, openAiToolCallsToChatParts, OpenAiStreamingToolCallAccumulator, toOpenAiMessages, type ICoreAgentLanguageModelRequestOptions } from './openAiChatCompletions.js';

import type { ICoreAgentModelResult } from './harness/coreAgentAgento11y.js';

type ICoreAgentModelResponse = { stream: AsyncIterable<ResponsePart>; result: Promise<ICoreAgentModelResult> };
interface CompletionMetadata {
	id?: string;
	model?: string;
	usage?: {
		prompt_tokens?: number;
		completion_tokens?: number;
		total_tokens?: number;
		prompt_tokens_details?: { cached_tokens?: number; cache_write_tokens?: number };
		completion_tokens_details?: { reasoning_tokens?: number };
	};
}

export async function sendChatRequest(model: string, messages: AgentMessage[], options: ICoreAgentLanguageModelRequestOptions, token: CancellationToken): Promise<ICoreAgentModelResponse> {
	const { url, token: key } = readAgniModelEnv();
	if (!url || !key) { throw new Error('Set AGNI_LLM_URL and AGNI_LLM_KEY before running Agni.'); }
	const endpoint = validateCoreAgentEndpoint(url);
	const metadata: { responseId?: string; responseModel?: string; usage?: ICoreAgentModelResult['usage'] } = {};
	const captureMetadata = (body: string) => {
		const value = JSON.parse(body) as CompletionMetadata;
		if (value.id) { metadata.responseId = value.id; }
		if (value.model) { metadata.responseModel = value.model; }
		if (value.usage) {
			metadata.usage = { inputTokens: value.usage.prompt_tokens, outputTokens: value.usage.completion_tokens, totalTokens: value.usage.total_tokens, cacheReadInputTokens: value.usage.prompt_tokens_details?.cached_tokens, cacheWriteInputTokens: value.usage.prompt_tokens_details?.cache_write_tokens, reasoningTokens: value.usage.completion_tokens_details?.reasoning_tokens };
		}
	};
	const controller = new AbortController();
	const subscription = token.onCancellationRequested(() => controller.abort());
	if (token.isCancellationRequested) { controller.abort(); }
	const fetchWithRetry = async (): Promise<Response> => {
		const delays = [500, 1000];
		for (let attempt = 0; ; attempt++) {
			try {
				return await fetch(endpoint, { method: 'POST', headers: authorizationHeader(key!), body: JSON.stringify({ ...JSON.parse(buildChatCompletionsRequestBody(model, toOpenAiMessages(messages), true, options, resolveCoreAgentRequestProfile(model, CORE_AGENT_DEFAULT_PROVIDER_ORDER))), stream_options: { include_usage: true } }), signal: controller.signal, redirect: 'error' });
			} catch (error) {
				if (controller.signal.aborted || attempt >= delays.length) {
					if (controller.signal.aborted) { throw error; }
					const cause = error instanceof Error ? error : new Error(String(error));
					const code = (cause as NodeJS.ErrnoException).cause && typeof (cause as NodeJS.ErrnoException).cause === 'object'
						? ((cause as NodeJS.ErrnoException).cause as NodeJS.ErrnoException).code
						: (cause as NodeJS.ErrnoException).code;
					throw new Error(`Could not connect to the configured model service after ${attempt + 1} attempts${code ? ` (${code})` : ''}. Check your network and model endpoint, then retry the conversation.`, { cause });
				}
				await new Promise<void>((resolve, reject) => {
					const onAbort = () => { clearTimeout(timer); reject(error); };
					const timer = setTimeout(() => { controller.signal.removeEventListener('abort', onAbort); resolve(); }, delays[attempt]);
					controller.signal.addEventListener('abort', onAbort, { once: true });
				});
			}
		}
	};
	async function* stream(): AsyncGenerator<ResponsePart> {
		try {
			const response = await fetchWithRetry();
			if (!response.ok) { throw new Error(`Model request failed: HTTP ${response.status}`); }
			if (!response.headers.get('content-type')?.includes('text/event-stream')) {
				const body = await response.text();
				captureMetadata(body);
				const parts = extractPartsFromChatCompletionJson(body);
				if (parts.text) { yield { type: 'text', value: parts.text }; }
				yield* openAiToolCallsToChatParts(parts.toolCalls);
				return;
			}
			if (!response.body) { throw new Error('Model returned an empty stream.'); }
			const reader = response.body.getReader();
			const decoder = new TextDecoder();
			const calls = new OpenAiStreamingToolCallAccumulator();
			let pending = '';
			try {
				streamLoop: while (true) {
					const { done, value } = await reader.read();
					pending += decoder.decode(value, { stream: !done });
					// Some providers leave the SSE connection open and omit the final
					// newline after [DONE]. The sentinel is complete on its own.
					if (/^data:\s*\[DONE\]\r?$/.test(pending.trim())) { break streamLoop; }
					const lines = pending.split('\n');
					pending = done ? '' : lines.pop()!;
					for (const line of lines) {
						if (!line.startsWith('data:')) { continue; }
						const data = line.slice(5).trim();
						if (!data) { continue; }
						if (data === '[DONE]') { break streamLoop; }
						captureMetadata(data);
						const finishReason = (JSON.parse(data) as { choices?: { finish_reason?: unknown }[] }).choices?.[0]?.finish_reason;
						applySseToolCallsFromDataLine(data, calls);
						const parts = extractPartsFromSseDataLine(data);
						if (parts.text) { yield { type: 'text', value: parts.text }; }
						if (parts.reasoning) { yield { type: 'thinking', value: parts.reasoning }; }
						// Some OpenAI-compatible providers send a terminal finish_reason but
						// leave the SSE connection open. Honor the signal after processing
						// this final chunk so the caller can finish the conversation turn.
						if (finishReason !== undefined && finishReason !== null) { break streamLoop; }
					}
					if (done) { break; }
				}
			} finally { void reader.cancel().catch(() => {}); }
			yield* openAiToolCallsToChatParts(calls.getCompletedToolCalls());
		} finally { subscription.dispose(); }
	}
	return { stream: stream(), result: Promise.resolve(metadata) };
}
