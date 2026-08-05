/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IJSONSchema } from '../../../../base/common/jsonSchema.js';
import { ChatMessageRole, IChatMessage, IChatMessageToolResultPart, IChatResponseToolUsePart } from '../../chat/common/languageModels.js';
import { normalizeToolParameters } from './tools/coreAgentToolUtils.js';

export interface OpenAiChatMessage {
	role: 'system' | 'user' | 'assistant' | 'tool';
	content?: string | null;
	tool_calls?: OpenAiToolCall[];
	tool_call_id?: string;
	name?: string;
}

export interface OpenAiToolDefinition {
	type: 'function';
	function: {
		name: string;
		description: string;
		parameters: IJSONSchema;
	};
}

export interface OpenAiToolCall {
	id: string;
	type: 'function';
	function: {
		name: string;
		arguments: string;
	};
}

export interface OpenAiToolCallDelta {
	index: number;
	id?: string;
	type?: 'function';
	function?: {
		name?: string;
		arguments?: string;
	};
}

export interface ICoreAgentLanguageModelRequestOptions {
	tools?: OpenAiToolDefinition[];
	toolChoice?: 'auto' | 'none' | { type: 'function'; function: { name: string } };
}

export interface OpenAiChatCompletionParts {
	text: string;
	toolCalls: OpenAiToolCall[];
}

export function getToolOpenAiName(toolId: string, toolReferenceName?: string): string {
	return toolReferenceName ?? toolId;
}

export function toOpenAiMessages(messages: IChatMessage[]): OpenAiChatMessage[] {
	const result: OpenAiChatMessage[] = [];
	for (const message of messages) {
		const textParts: string[] = [];
		const toolUseParts: IChatResponseToolUsePart[] = [];
		const toolResultParts: IChatMessageToolResultPart[] = [];

		for (const part of message.content) {
			if (part.type === 'text') {
				textParts.push(part.value);
			} else if (part.type === 'tool_use') {
				toolUseParts.push(part);
			} else if (part.type === 'tool_result') {
				toolResultParts.push(part);
			}
		}

		if (toolResultParts.length > 0) {
			for (const toolResult of toolResultParts) {
				result.push({
					role: 'tool',
					tool_call_id: toolResult.toolCallId,
					content: toolResultPartsToText(toolResult),
				});
			}
			if (textParts.length === 0 && toolUseParts.length === 0) {
				continue;
			}
		}

		const role = message.role === ChatMessageRole.Assistant ? 'assistant'
			: message.role === ChatMessageRole.System ? 'system'
				: 'user';

		if (role === 'assistant' && toolUseParts.length > 0) {
			result.push({
				role: 'assistant',
				content: textParts.length > 0 ? textParts.join('') : null,
				tool_calls: toolUseParts.map(part => ({
					id: part.toolCallId,
					type: 'function',
					function: {
						name: part.name,
						arguments: JSON.stringify(part.parameters ?? {}),
					},
				})),
			});
			continue;
		}

		result.push({
			role,
			content: textParts.join(''),
		});
	}
	return result;
}

function toolResultPartsToText(part: IChatMessageToolResultPart): string {
	const chunks: string[] = [];
	for (const valuePart of part.value) {
		if (valuePart.type === 'text') {
			chunks.push(valuePart.value);
		}
	}
	if (part.isError) {
		return chunks.join('') || 'Tool error';
	}
	return chunks.join('') || '(empty tool result)';
}

export function extractPartsFromChatCompletionJson(body: string): OpenAiChatCompletionParts {
	let parsed: unknown;
	try {
		parsed = JSON.parse(body);
	} catch {
		return { text: '', toolCalls: [] };
	}
	if (!parsed || typeof parsed !== 'object') {
		return { text: '', toolCalls: [] };
	}
	const choices = (parsed as { choices?: unknown }).choices;
	if (!Array.isArray(choices) || choices.length === 0) {
		return { text: '', toolCalls: [] };
	}
	const first = choices[0];
	if (!first || typeof first !== 'object') {
		return { text: '', toolCalls: [] };
	}

	const message = (first as { message?: unknown }).message;
	if (message && typeof message === 'object') {
		const content = (message as { content?: unknown }).content;
		const toolCallsRaw = (message as { tool_calls?: unknown }).tool_calls;
		return {
			text: typeof content === 'string' ? content : extractReasoningContent(message),
			toolCalls: parseToolCalls(toolCallsRaw),
		};
	}

	const delta = (first as { delta?: unknown }).delta;
	if (delta && typeof delta === 'object') {
		const content = (delta as { content?: unknown }).content;
		const toolCallsRaw = (delta as { tool_calls?: unknown }).tool_calls;
		return {
			text: typeof content === 'string' ? content : '',
			toolCalls: parseToolCalls(toolCallsRaw),
		};
	}

	return { text: '', toolCalls: [] };
}

function extractReasoningContent(message: object): string {
	const reasoning = (message as { reasoning_content?: unknown }).reasoning_content;
	return typeof reasoning === 'string' ? reasoning : '';
}

export function extractTextFromChatCompletionJson(body: string): string {
	return extractPartsFromChatCompletionJson(body).text;
}

export function extractTextFromSseDataLine(data: string): string {
	if (data === '[DONE]') {
		return '';
	}
	return extractPartsFromChatCompletionJson(data).text;
}

export function extractPartsFromSseDataLine(data: string): OpenAiChatCompletionParts {
	if (data === '[DONE]') {
		return { text: '', toolCalls: [] };
	}
	return extractPartsFromChatCompletionJson(data);
}

export function parseToolCalls(raw: unknown): OpenAiToolCall[] {
	if (!Array.isArray(raw)) {
		return [];
	}
	const result: OpenAiToolCall[] = [];
	for (const item of raw) {
		if (!item || typeof item !== 'object') {
			continue;
		}
		const id = (item as { id?: unknown }).id;
		const fn = (item as { function?: unknown }).function;
		if (typeof id !== 'string' || !fn || typeof fn !== 'object') {
			continue;
		}
		const name = (fn as { name?: unknown }).name;
		if (typeof name !== 'string') {
			continue;
		}
		result.push({
			id,
			type: 'function',
			function: {
				name,
				arguments: extractToolCallArgumentsFromFunction(fn as object) ?? '{}',
			},
		});
	}
	return result;
}

function serializeToolCallArguments(args: unknown): string {
	if (typeof args === 'string') {
		return args;
	}
	if (args && typeof args === 'object') {
		try {
			return JSON.stringify(args);
		} catch {
			return '{}';
		}
	}
	return '{}';
}

function extractToolCallArgumentsFromFunction(fn: object): string | undefined {
	const record = fn as Record<string, unknown>;
	for (const key of ['arguments', 'input', 'parameters'] as const) {
		const value = record[key];
		if (value !== undefined && value !== null) {
			return serializeToolCallArguments(value);
		}
	}
	return undefined;
}

export class OpenAiStreamingToolCallAccumulator {
	private readonly _calls = new Map<number, { id?: string; name?: string; arguments: string }>();

	applyDeltas(deltas: OpenAiToolCallDelta[]): void {
		for (const delta of deltas) {
			let entry = this._calls.get(delta.index);
			if (!entry) {
				entry = { arguments: '' };
				this._calls.set(delta.index, entry);
			}
			if (delta.id) {
				entry.id = delta.id;
			}
			if (delta.function?.name) {
				entry.name = delta.function.name;
			}
			if (delta.function?.arguments !== undefined) {
				const incoming = delta.function.arguments;
				if (incoming.startsWith('{') && entry.arguments.startsWith('{')) {
					// Some providers re-send a complete JSON object each chunk (cumulative style).
					try {
						JSON.parse(incoming);
						entry.arguments = incoming;
					} catch {
						entry.arguments += incoming;
					}
				} else {
					entry.arguments += incoming;
				}
			}
		}
	}

	getCompletedToolCalls(): OpenAiToolCall[] {
		const result: OpenAiToolCall[] = [];
		for (const index of [...this._calls.keys()].sort((a, b) => a - b)) {
			const entry = this._calls.get(index)!;
			if (!entry.id || !entry.name) {
				continue;
			}
			result.push({
				id: entry.id,
				type: 'function',
				function: {
					name: entry.name,
					arguments: entry.arguments || '{}',
				},
			});
		}
		return result;
	}
}

export function parseToolCallDeltas(raw: unknown): OpenAiToolCallDelta[] {
	if (!Array.isArray(raw)) {
		return [];
	}
	const result: OpenAiToolCallDelta[] = [];
	for (const item of raw) {
		if (!item || typeof item !== 'object') {
			continue;
		}
		const rawIndex = (item as { index?: unknown }).index;
		const index = typeof rawIndex === 'number' ? rawIndex : result.length;
		const fn = (item as { function?: unknown }).function;
		result.push({
			index,
			id: typeof (item as { id?: unknown }).id === 'string' ? (item as { id: string }).id : undefined,
			type: (item as { type?: unknown }).type === 'function' ? 'function' : undefined,
			function: fn && typeof fn === 'object' ? {
				name: typeof (fn as { name?: unknown }).name === 'string' ? (fn as { name: string }).name : undefined,
				arguments: extractToolCallArgumentsFromFunction(fn as object),
			} : undefined,
		});
	}
	return result;
}

/** Apply tool call deltas from a single SSE `data:` JSON payload into the accumulator. */
export function applySseToolCallsFromDataLine(data: string, accumulator: OpenAiStreamingToolCallAccumulator): void {
	if (data === '[DONE]') {
		return;
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(data);
	} catch {
		return;
	}
	if (!parsed || typeof parsed !== 'object') {
		return;
	}
	const choices = (parsed as { choices?: unknown }).choices;
	if (!Array.isArray(choices) || choices.length === 0) {
		return;
	}
	const choice = choices[0];
	if (!choice || typeof choice !== 'object') {
		return;
	}

	const deltaToolCalls = parseToolCallDeltas((choice as { delta?: { tool_calls?: unknown } }).delta?.tool_calls);
	if (deltaToolCalls.length > 0) {
		accumulator.applyDeltas(deltaToolCalls);
	}

	const messageToolCalls = parseToolCalls((choice as { message?: { tool_calls?: unknown } }).message?.tool_calls);
	for (let i = 0; i < messageToolCalls.length; i++) {
		const call = messageToolCalls[i]!;
		accumulator.applyDeltas([{
			index: i,
			id: call.id,
			type: 'function',
			function: call.function,
		}]);
	}
}

/** Replay SSE JSON event lines and return completed tool calls (for tests and fixtures). */
export function replaySseToolCalls(events: readonly string[]): OpenAiToolCall[] {
	const accumulator = new OpenAiStreamingToolCallAccumulator();
	for (const event of events) {
		applySseToolCallsFromDataLine(event, accumulator);
	}
	return accumulator.getCompletedToolCalls();
}

export function openAiToolCallsToChatParts(toolCalls: OpenAiToolCall[]): IChatResponseToolUsePart[] {
	return toolCalls.map(call => ({
		type: 'tool_use',
		name: call.function.name,
		toolCallId: call.id,
		parameters: normalizeToolParameters(call.function.arguments),
	}));
}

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

export function splitSseChunk(chunk: string): [completeLines: string[], remainder: string] {
	const lines = chunk.split('\n');
	const remainder = lines.pop() ?? '';
	return [lines.filter(line => line !== ''), remainder];
}

export function buildChatCompletionsRequestBody(
	modelId: string,
	messages: OpenAiChatMessage[],
	stream: boolean,
	options?: ICoreAgentLanguageModelRequestOptions,
): string {
	const body: Record<string, unknown> = {
		model: modelId,
		messages,
		stream,
	};
	if (options?.tools?.length) {
		body.tools = options.tools;
		body.tool_choice = options.toolChoice ?? 'auto';
	}
	return JSON.stringify(body);
}

export function authorizationHeader(token: string): Record<string, string> {
	return {
		'Authorization': `Bearer ${token}`,
		'Content-Type': 'application/json',
		'Accept': 'text/event-stream, application/json',
	};
}

export function toOpenAiToolDefinitions(tools: readonly { id: string; toolReferenceName?: string; modelDescription: string; displayName: string; inputSchema?: IJSONSchema }[]): OpenAiToolDefinition[] {
	return tools.map(tool => ({
		type: 'function',
		function: {
			name: getToolOpenAiName(tool.id, tool.toolReferenceName),
			description: tool.modelDescription || tool.displayName,
			parameters: tool.inputSchema ?? { type: 'object', properties: {} },
		},
	}));
}

export function resolveToolIdFromOpenAiName(name: string, tools: readonly { id: string; toolReferenceName?: string }[]): string | undefined {
	for (const tool of tools) {
		if (tool.id === name || tool.toolReferenceName === name) {
			return tool.id;
		}
	}
	return undefined;
}
