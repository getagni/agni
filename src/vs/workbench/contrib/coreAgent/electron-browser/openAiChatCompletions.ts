/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../base/common/cancellation.js';
import { streamToBuffer, VSBuffer, VSBufferReadableStream } from '../../../../base/common/buffer.js';
import { listenStream } from '../../../../base/common/stream.js';
import { IRequestContext } from '../../../../base/parts/request/common/request.js';
import { IChatResponsePart, ILanguageModelChatRequestOptions, ILanguageModelChatResponse } from '../../chat/common/languageModels.js';
import {
	coalesceStreamingTextChunk,
	applySseToolCallsFromDataLine,
	extractPartsFromChatCompletionJson,
	extractPartsFromSseDataLine,
	ICoreAgentLanguageModelRequestOptions,
	openAiToolCallsToChatParts,
	OpenAiStreamingToolCallAccumulator,
	parseToolCallDeltas,
	splitSseChunk,
} from '../common/openAiChatCompletions.js';
import { extractFinishReasonFromSseDataLine, formatToolCallParseLogLine } from '../common/harness/coreAgentHarnessDebug.js';

export {
	applySseToolCallsFromDataLine,
	authorizationHeader,
	buildChatCompletionsRequestBody,
	coalesceStreamingTextChunk,
	extractPartsFromChatCompletionJson,
	extractPartsFromSseDataLine,
	extractTextFromChatCompletionJson,
	extractTextFromSseDataLine,
	foldStreamingTextChunks,
	openAiToolCallsToChatParts,
	replaySseToolCalls,
	resolveToolIdFromOpenAiName,
	splitSseChunk,
	toOpenAiMessages,
	toOpenAiToolDefinitions,
} from '../common/openAiChatCompletions.js';

export type { ICoreAgentLanguageModelRequestOptions, OpenAiChatMessage, OpenAiToolCall, OpenAiToolDefinition } from '../common/openAiChatCompletions.js';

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

function processSseDataLine(
	data: string,
	toolCallAccumulator: OpenAiStreamingToolCallAccumulator,
	debugLog?: CoreAgentStreamDebugLog,
	sseEventIndex?: number,
): void {
	if (data.includes('tool_calls')) {
		debugLog?.(`[CoreAgent][stream][raw] ${data}`);
	}

	let deltaToolCallCount = 0;
	if (data !== '[DONE]') {
		try {
			const parsed = JSON.parse(data) as { choices?: { delta?: { tool_calls?: unknown } }[] };
			deltaToolCallCount = parseToolCallDeltas(parsed.choices?.[0]?.delta?.tool_calls).length;
		} catch {
			// ignore malformed SSE payload
		}
	}

	applySseToolCallsFromDataLine(data, toolCallAccumulator);

	if (!debugLog || sseEventIndex === undefined) {
		return;
	}
	if (deltaToolCallCount > 0 || data.includes('tool_calls')) {
		debugLog(formatToolCallParseLogLine(sseEventIndex, deltaToolCallCount, toolCallAccumulator.getAccumulatedDebugState()));
		const finishReason = extractFinishReasonFromSseDataLine(data);
		if (finishReason === 'tool_calls') {
			const hasEmptyArgs = toolCallAccumulator.getAccumulatedDebugState().some(entry =>
				!entry.arguments || entry.arguments === '{}' || entry.arguments.trim() === '');
			if (hasEmptyArgs) {
				debugLog(`[CoreAgent][parse] sse#${sseEventIndex} WARNING: args empty at finish_reason=tool_calls`);
			}
		}
	}
}

function getCoreAgentRequestOptions(options: ILanguageModelChatRequestOptions): ICoreAgentLanguageModelRequestOptions | undefined {
	const tools = (options as ICoreAgentLanguageModelRequestOptions).tools;
	if (!tools?.length) {
		return undefined;
	}
	return {
		tools,
		toolChoice: (options as ICoreAgentLanguageModelRequestOptions).toolChoice,
	};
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

/** Incrementally parse an SSE response body and yield text deltas and tool calls as they arrive. */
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
		let accumulatedReasoning = '';
		let lineRemainder = '';
		let networkChunkIndex = 0;
		let sseEventIndex = 0;
		let yieldIndex = 0;
		const startedAt = Date.now();
		let lastChunkAt = startedAt;
		const toolCallAccumulator = new OpenAiStreamingToolCallAccumulator();
		let emittedToolCallCount = 0;

		const yieldParts = (data: string) => {
			const yielded: IChatResponsePart[] = [];
			const parts = extractPartsFromSseDataLine(data);
			if (parts.reasoning) {
				const coalesced = coalesceStreamingTextChunk(accumulatedReasoning, parts.reasoning);
				accumulatedReasoning = coalesced.accumulated;
				if (coalesced.delta) {
					yieldIndex++;
					yielded.push({ type: 'thinking', value: coalesced.delta });
				}
			}
			if (parts.text) {
				const coalesced = coalesceStreamingTextChunk(accumulated, parts.text);
				accumulated = coalesced.accumulated;
				if (coalesced.delta) {
					yieldIndex++;
					yielded.push({ type: 'text', value: coalesced.delta });
				}
			}
			return yielded;
		};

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
						continue;
					}
					const trimmed = line.trim();
					if (!trimmed.startsWith('data:')) {
						continue;
					}
					const data = trimmed.slice('data:'.length).trim();
					sseEventIndex++;
					if (data === '[DONE]') {
						continue;
					}

					for (const part of yieldParts(data)) {
						yield part;
					}

					processSseDataLine(data, toolCallAccumulator, debugLog, sseEventIndex);
				}
			}

			if (lineRemainder.trim()) {
				const trimmed = lineRemainder.trim();
				if (trimmed.startsWith('data:')) {
					const data = trimmed.slice('data:'.length).trim();
					if (data !== '[DONE]') {
						for (const part of yieldParts(data)) {
							yield part;
						}
						processSseDataLine(data, toolCallAccumulator, debugLog, sseEventIndex);
					}
				}
			}

			const completedToolCalls = toolCallAccumulator.getCompletedToolCalls(message => debugLog?.(message));
			for (let i = emittedToolCallCount; i < completedToolCalls.length; i++) {
				for (const part of openAiToolCallsToChatParts([completedToolCalls[i]!])) {
					yield part;
				}
			}
			emittedToolCallCount = completedToolCalls.length;

			debugLog?.(
				`[CoreAgent][stream] complete totalMs=${Date.now() - startedAt} networkChunks=${networkChunkIndex} `
				+ `sseEvents=${sseEventIndex} yields=${yieldIndex} toolCalls=${completedToolCalls.length}`,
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

export function createLanguageModelResponseFromCompletion(body: string): ILanguageModelChatResponse {
	const parts = extractPartsFromChatCompletionJson(body);
	async function* stream(): AsyncGenerator<IChatResponsePart> {
		if (parts.reasoning) {
			yield { type: 'thinking', value: parts.reasoning };
		}
		if (parts.text) {
			yield { type: 'text', value: parts.text };
		}
		for (const toolPart of openAiToolCallsToChatParts(parts.toolCalls)) {
			yield toolPart;
		}
	}
	return {
		stream: stream(),
		result: Promise.resolve(undefined),
	};
}

export function createLanguageModelResponseFromText(text: string): ILanguageModelChatResponse {
	return createLanguageModelResponseFromCompletion(JSON.stringify({
		choices: [{ message: { content: text } }],
	}));
}

export function isStreamingResponse(context: IRequestContext): boolean {
	const contentType = context.res.headers['content-type'];
	if (typeof contentType === 'string' && contentType.includes('text/event-stream')) {
		return true;
	}
	return false;
}

export { getCoreAgentRequestOptions };
