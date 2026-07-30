/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../base/common/cancellation.js';
import { streamToBuffer, VSBuffer, VSBufferReadableStream } from '../../../../base/common/buffer.js';
import { listenStream } from '../../../../base/common/stream.js';
import { IRequestContext } from '../../../../base/parts/request/common/request.js';
import { ChatMessageRole, IChatMessage, IChatResponsePart, ILanguageModelChatResponse } from '../../chat/common/languageModels.js';

export type CoreAgentStreamDebugLog = (message: string) => void;

function truncateForLog(text: string, max = 160): string {
	if (text.length <= max) {
		return text;
	}
	return `${text.slice(0, max)}… (+${text.length - max} chars)`;
}

function previewText(text: string, max = 80): string {
	return truncateForLog(text.replace(/\s+/g, ' ').trim(), max);
}

export interface OpenAiChatMessage {
	role: 'system' | 'user' | 'assistant';
	content: string;
}

export function toOpenAiMessages(messages: IChatMessage[]): OpenAiChatMessage[] {
	const result: OpenAiChatMessage[] = [];
	for (const message of messages) {
		let text = '';
		for (const part of message.content) {
			if (part.type === 'text') {
				text += part.value;
			}
		}
		const role = message.role === ChatMessageRole.Assistant ? 'assistant'
			: message.role === ChatMessageRole.System ? 'system'
				: 'user';
		result.push({ role, content: text });
	}
	return result;
}

export function extractTextFromChatCompletionJson(body: string): string {
	let parsed: unknown;
	try {
		parsed = JSON.parse(body);
	} catch {
		return '';
	}
	if (!parsed || typeof parsed !== 'object') {
		return '';
	}
	const choices = (parsed as { choices?: unknown }).choices;
	if (!Array.isArray(choices) || choices.length === 0) {
		return '';
	}
	const first = choices[0];
	if (!first || typeof first !== 'object') {
		return '';
	}
	const message = (first as { message?: unknown }).message;
	if (message && typeof message === 'object') {
		const content = (message as { content?: unknown }).content;
		if (typeof content === 'string') {
			return content;
		}
		const reasoning = (message as { reasoning_content?: unknown }).reasoning_content;
		if (typeof reasoning === 'string') {
			return reasoning;
		}
	}
	const delta = (first as { delta?: unknown }).delta;
	if (delta && typeof delta === 'object') {
		const content = (delta as { content?: unknown }).content;
		if (typeof content === 'string') {
			return content;
		}
	}
	return '';
}

export function extractTextFromSseDataLine(data: string): string {
	if (data === '[DONE]') {
		return '';
	}
	return extractTextFromChatCompletionJson(data);
}

/**
 * Some OpenAI-compatible endpoints send true deltas per SSE chunk; others resend
 * the full assistant text so far. Normalize to { accumulated, delta }.
 */
export function coalesceStreamingTextChunk(accumulated: string, chunk: string): { accumulated: string; delta: string } {
	if (!chunk) {
		return { accumulated, delta: '' };
	}
	if (accumulated && chunk.startsWith(accumulated)) {
		return { accumulated: chunk, delta: chunk.slice(accumulated.length) };
	}
	return { accumulated: accumulated + chunk, delta: chunk };
}

export function foldStreamingTextChunks(chunks: readonly string[]): string {
	let accumulated = '';
	for (const chunk of chunks) {
		accumulated = coalesceStreamingTextChunk(accumulated, chunk).accumulated;
	}
	return accumulated;
}

/** Split an SSE network chunk into complete lines and a trailing partial line. */
export function splitSseChunk(chunk: string): [completeLines: string[], remainder: string] {
	const lines = chunk.split('\n');
	const remainder = lines.pop() ?? '';
	return [lines.filter(line => line !== ''), remainder];
}

async function* iterateVsBufferStream(stream: VSBufferReadableStream, token: CancellationToken): AsyncGenerator<VSBuffer> {
	const queue: VSBuffer[] = [];
	let pending: (() => void) | undefined;
	let done = false;
	let streamError: Error | undefined;

	listenStream(stream, {
		onData: data => {
			queue.push(data);
			pending?.();
			pending = undefined;
		},
		onError: error => {
			streamError = error;
			pending?.();
			pending = undefined;
		},
		onEnd: () => {
			done = true;
			pending?.();
			pending = undefined;
		},
	}, token);

	while (!token.isCancellationRequested) {
		if (streamError) {
			throw streamError;
		}
		if (queue.length > 0) {
			yield queue.shift()!;
			continue;
		}
		if (done) {
			break;
		}
		await new Promise<void>(resolve => {
			pending = resolve;
		});
	}
}

/** Incrementally parse an SSE response body and yield text deltas as they arrive. */
export function createStreamingSseLanguageModelResponse(
	readable: VSBufferReadableStream,
	token: CancellationToken,
	debugLog?: CoreAgentStreamDebugLog,
): ILanguageModelChatResponse {
	let resultResolve!: () => void;
	let resultReject!: (err: unknown) => void;
	const result = new Promise<void>((resolve, reject) => {
		resultResolve = resolve;
		resultReject = reject;
	});

	async function* stream(): AsyncGenerator<IChatResponsePart> {
		let accumulated = '';
		let lineRemainder = '';
		let networkChunkIndex = 0;
		let sseEventIndex = 0;
		let yieldIndex = 0;
		const startedAt = Date.now();
		let lastChunkAt = startedAt;
		try {
			debugLog?.('[CoreAgent][stream] parsing SSE body incrementally');
			for await (const buffer of iterateVsBufferStream(readable, token)) {
				if (token.isCancellationRequested) {
					break;
				}
				networkChunkIndex++;
				const now = Date.now();
				const rawChunk = buffer.toString();
				debugLog?.(
					`[CoreAgent][stream] network chunk #${networkChunkIndex} +${now - lastChunkAt}ms `
					+ `bytes=${buffer.byteLength} preview=${JSON.stringify(previewText(rawChunk))}`,
				);
				lastChunkAt = now;

				const [lines, remainder] = splitSseChunk(lineRemainder + rawChunk);
				lineRemainder = remainder;
				for (const line of lines) {
					if (line.startsWith(':')) {
						debugLog?.(`[CoreAgent][stream] sse comment: ${JSON.stringify(previewText(line))}`);
						continue;
					}
					const trimmed = line.trim();
					if (!trimmed.startsWith('data:')) {
						if (trimmed) {
							debugLog?.(`[CoreAgent][stream] sse non-data line: ${JSON.stringify(previewText(trimmed))}`);
						}
						continue;
					}
					const data = trimmed.slice('data:'.length).trim();
					sseEventIndex++;
					if (data === '[DONE]') {
						debugLog?.(`[CoreAgent][stream] sse event #${sseEventIndex}: [DONE]`);
						continue;
					}
					const piece = extractTextFromSseDataLine(data);
					debugLog?.(
						`[CoreAgent][stream] sse event #${sseEventIndex} dataPreview=${JSON.stringify(previewText(data))} `
						+ `pieceLen=${piece.length} piecePreview=${JSON.stringify(previewText(piece))}`,
					);
					if (!piece) {
						continue;
					}
					const coalesced = coalesceStreamingTextChunk(accumulated, piece);
					accumulated = coalesced.accumulated;
					if (coalesced.delta) {
						yieldIndex++;
						debugLog?.(
							`[CoreAgent][stream] yield #${yieldIndex} deltaLen=${coalesced.delta.length} `
							+ `deltaPreview=${JSON.stringify(previewText(coalesced.delta))} accumulatedLen=${accumulated.length}`,
						);
						yield { type: 'text', value: coalesced.delta };
					} else {
						debugLog?.('[CoreAgent][stream] sse event produced no new delta (duplicate/cumulative chunk)');
					}
				}
			}
			if (lineRemainder.trim()) {
				const trimmed = lineRemainder.trim();
				if (trimmed.startsWith('data:')) {
					const data = trimmed.slice('data:'.length).trim();
					sseEventIndex++;
					debugLog?.(
						`[CoreAgent][stream] sse trailing event #${sseEventIndex} dataPreview=${JSON.stringify(previewText(data))}`,
					);
					const piece = extractTextFromSseDataLine(data);
					if (piece) {
						const coalesced = coalesceStreamingTextChunk(accumulated, piece);
						if (coalesced.delta) {
							yieldIndex++;
							debugLog?.(
								`[CoreAgent][stream] yield #${yieldIndex} (trailing) deltaLen=${coalesced.delta.length} `
								+ `deltaPreview=${JSON.stringify(previewText(coalesced.delta))}`,
							);
							yield { type: 'text', value: coalesced.delta };
						}
					}
				}
			}
			debugLog?.(
				`[CoreAgent][stream] complete totalMs=${Date.now() - startedAt} networkChunks=${networkChunkIndex} `
				+ `sseEvents=${sseEventIndex} yields=${yieldIndex} accumulatedLen=${accumulated.length}`,
			);
			resultResolve();
		} catch (err) {
			debugLog?.(`[CoreAgent][stream] error after ${Date.now() - startedAt}ms: ${err instanceof Error ? err.message : String(err)}`);
			resultReject(err);
			throw err;
		}
	}

	return {
		stream: stream(),
		result,
	};
}

export async function readRequestBodyAsText(context: IRequestContext, token: CancellationToken): Promise<string> {
	const buffer = await streamToBuffer(context.stream);
	if (token.isCancellationRequested) {
		return '';
	}
	return buffer.toString();
}

export function createLanguageModelResponseFromText(text: string): ILanguageModelChatResponse {
	async function* stream(): AsyncGenerator<IChatResponsePart> {
		if (text) {
			yield { type: 'text', value: text };
		}
	}
	return {
		stream: stream(),
		result: Promise.resolve(undefined),
	};
}

export function isStreamingResponse(context: IRequestContext): boolean {
	const contentType = context.res.headers['content-type'];
	if (typeof contentType === 'string' && contentType.includes('text/event-stream')) {
		return true;
	}
	return false;
}

export function buildChatCompletionsRequestBody(modelId: string, messages: OpenAiChatMessage[], stream: boolean): string {
	return JSON.stringify({
		model: modelId,
		messages,
		stream,
	});
}

export function authorizationHeader(token: string): Record<string, string> {
	return {
		'Authorization': `Bearer ${token}`,
		'Content-Type': 'application/json',
		'Accept': 'text/event-stream, application/json',
	};
}
