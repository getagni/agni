/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { ChatMessageRole, IChatMessage } from '../../chat/common/languageModels.js';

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
