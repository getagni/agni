/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IJSONSchema } from '../../../../base/common/jsonSchema.js';
import { ChatMessageRole, IChatMessage, IChatMessageToolResultPart, IChatResponseToolUsePart } from '../../chat/common/languageModels.js';
import { AskQuestionsToolId } from '../../chat/common/tools/builtinTools/askQuestionsTool.js';
import { ManageTodoListToolToolId } from '../../chat/common/tools/builtinTools/manageTodoListTool.js';
import { ReviewPlanToolId } from '../../chat/common/tools/builtinTools/reviewPlanTool.js';
import { TaskCompleteToolId } from '../../chat/common/tools/builtinTools/taskCompleteTool.js';
import { type OpenAiToolCall, parseToolCalls } from './coreAgentToolCallParser.js';
import { ICoreAgentProviderProfile } from './coreAgentProviderProfile.js';
import { CORE_AGENT_TOOL_OPENAI_NAMES } from './coreAgentConstants.js';
import { normalizeToolParameters } from './tools/coreAgentToolUtils.js';

export type { OpenAiToolCall, OpenAiToolCallDelta } from './coreAgentToolCallParser.js';
export {
	applySseToolCallsFromDataLine,
	extractToolCallArguments,
	normalizeToolCallItem,
	OpenAiStreamingToolCallAccumulator,
	parseToolCallDeltas,
	parseToolCalls,
	replaySseToolCalls,
	serializeToolCallArguments,
	synthesizeToolCallId,
} from './coreAgentToolCallParser.js';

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

export interface ICoreAgentLanguageModelRequestOptions {
	tools?: OpenAiToolDefinition[];
	toolChoice?: 'auto' | 'none' | { type: 'function'; function: { name: string } };
}

export interface OpenAiChatCompletionParts {
	text: string;
	reasoning: string;
	toolCalls: OpenAiToolCall[];
}

export function getToolOpenAiName(toolId: string, toolReferenceName?: string): string {
	if (toolId === ManageTodoListToolToolId) {
		return toolId;
	}
	if (toolId === AskQuestionsToolId) {
		return CORE_AGENT_TOOL_OPENAI_NAMES.askQuestions;
	}
	if (toolId === ReviewPlanToolId) {
		return CORE_AGENT_TOOL_OPENAI_NAMES.reviewPlan;
	}
	if (toolId === TaskCompleteToolId) {
		return CORE_AGENT_TOOL_OPENAI_NAMES.taskComplete;
	}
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
		return { text: '', reasoning: '', toolCalls: [] };
	}
	if (!parsed || typeof parsed !== 'object') {
		return { text: '', reasoning: '', toolCalls: [] };
	}
	const choices = (parsed as { choices?: unknown }).choices;
	if (!Array.isArray(choices) || choices.length === 0) {
		return { text: '', reasoning: '', toolCalls: [] };
	}
	const first = choices[0];
	if (!first || typeof first !== 'object') {
		return { text: '', reasoning: '', toolCalls: [] };
	}

	const message = (first as { message?: unknown }).message;
	if (message && typeof message === 'object') {
		const content = (message as { content?: unknown }).content;
		const toolCallsRaw = (message as { tool_calls?: unknown }).tool_calls;
		return {
			text: typeof content === 'string' ? content : '',
			reasoning: extractReasoningContent(message),
			toolCalls: parseToolCalls(toolCallsRaw),
		};
	}

	const delta = (first as { delta?: unknown }).delta;
	if (delta && typeof delta === 'object') {
		const content = (delta as { content?: unknown }).content;
		const toolCallsRaw = (delta as { tool_calls?: unknown }).tool_calls;
		return {
			text: typeof content === 'string' ? content : '',
			reasoning: extractReasoningContent(delta),
			toolCalls: parseToolCalls(toolCallsRaw),
		};
	}

	return { text: '', reasoning: '', toolCalls: [] };
}

function extractReasoningContent(source: object): string {
	const reasoningContent = (source as { reasoning_content?: unknown }).reasoning_content;
	if (typeof reasoningContent === 'string') {
		return reasoningContent;
	}
	const reasoning = (source as { reasoning?: unknown }).reasoning;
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
		return { text: '', reasoning: '', toolCalls: [] };
	}
	return extractPartsFromChatCompletionJson(data);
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
	profile?: ICoreAgentProviderProfile,
): string {
	const body: Record<string, unknown> = {
		model: modelId,
		messages,
		stream,
	};
	if (options?.tools?.length) {
		body.tools = options.tools;
		body.tool_choice = options.toolChoice ?? 'auto';
		if (profile?.parallelToolCalls === false) {
			body.parallel_tool_calls = false;
		} else if (profile?.parallelToolCalls === true) {
			body.parallel_tool_calls = true;
		}
		if (typeof profile?.maxParallelToolCalls === 'number') {
			body.max_parallel_tool_calls = profile.maxParallelToolCalls;
		}
	}
	if (profile?.extraRequestFields) {
		Object.assign(body, profile.extraRequestFields);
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
