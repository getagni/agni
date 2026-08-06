/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IJSONSchema } from '../../../../../base/common/jsonSchema.js';
import { IChatResponseToolUsePart } from '../../../chat/common/languageModels.js';
import { OpenAiChatMessage, OpenAiToolDefinition } from '../openAiChatCompletions.js';

export interface ICoreAgentHarnessIterationLog {
	readonly iteration: number;
	readonly responseTextPreview: string;
	readonly toolCalls: readonly { name: string; toolCallId: string; parameters: unknown }[];
	readonly toolResults: readonly { toolCallId: string; preview: string; isError?: boolean }[];
}

const MAX_LOG_STRING = 240;

export function truncateForCoreAgentLog(value: string, max = MAX_LOG_STRING): string {
	const normalized = value.replace(/\s+/g, ' ').trim();
	if (normalized.length <= max) {
		return normalized;
	}
	return `${normalized.slice(0, max)}… (+${normalized.length - max} chars)`;
}

export function ensureToolCallIds(toolUses: IChatResponseToolUsePart[]): IChatResponseToolUsePart[] {
	return toolUses.map((toolUse, index) => ({
		...toolUse,
		toolCallId: toolUse.toolCallId?.trim() || `coreagent_call_${index + 1}`,
	}));
}

export function summarizeOpenAiMessagesForLog(messages: readonly OpenAiChatMessage[], tailCount = 6): string {
	const tail = messages.slice(-tailCount);
	return tail.map(message => {
		if (message.role === 'tool') {
			return `{role:tool id:${message.tool_call_id} content:${JSON.stringify(truncateForCoreAgentLog(message.content ?? ''))}}`;
		}
		if (message.role === 'assistant' && message.tool_calls?.length) {
			const calls = message.tool_calls.map(call => `${call.function.name}(${truncateForCoreAgentLog(call.function.arguments)})`).join(', ');
			return `{role:assistant tool_calls:[${calls}]}`;
		}
		return `{role:${message.role} content:${JSON.stringify(truncateForCoreAgentLog(message.content ?? ''))}}`;
	}).join('\n');
}

export function summarizeOpenAiToolDefinitionsForLog(tools: readonly OpenAiToolDefinition[]): string {
	if (tools.length === 0) {
		return '(none)';
	}
	return tools.map(tool => {
		const schema = tool.function.parameters as IJSONSchema | undefined;
		const required = Array.isArray(schema?.required) ? schema!.required!.join(',') : '';
		return `${tool.function.name}(required=[${required || '-'}])`;
	}).join(', ');
}

export function formatToolCallParseLogLine(
	sseEventIndex: number,
	deltaToolCallCount: number,
	accumulated: readonly { index: number; name?: string; arguments: string }[],
): string {
	const snapshots = accumulated.map(entry => {
		let normalized = entry.arguments || '{}';
		try {
			normalized = JSON.stringify(JSON.parse(normalized));
		} catch {
			// keep raw fragment
		}
		return `index=${entry.index} name=${entry.name ?? '?'} args=${JSON.stringify(truncateForCoreAgentLog(normalized, 120))}`;
	}).join(' | ') || '(none)';
	return `[CoreAgent][parse] sse#${sseEventIndex} deltaToolCalls=${deltaToolCallCount} → accumulated {${snapshots}}`;
}

export function extractFinishReasonFromSseDataLine(data: string): string | undefined {
	if (data === '[DONE]') {
		return undefined;
	}
	try {
		const parsed = JSON.parse(data) as { choices?: { finish_reason?: unknown }[] };
		const reason = parsed.choices?.[0]?.finish_reason;
		return typeof reason === 'string' ? reason : undefined;
	} catch {
		return undefined;
	}
}

export function formatHarnessIterationTrace(trace: readonly ICoreAgentHarnessIterationLog[]): string {
	return trace.map(entry => {
		const tools = entry.toolCalls.map(call =>
			`${call.name}(id=${call.toolCallId}, params=${JSON.stringify(call.parameters)})`).join('; ') || '(none)';
		const results = entry.toolResults.map(result =>
			`${result.toolCallId}:${result.isError ? 'ERR' : 'OK'} ${truncateForCoreAgentLog(result.preview, 120)}`).join('; ') || '(none)';
		return `#${entry.iteration + 1} text=${JSON.stringify(truncateForCoreAgentLog(entry.responseTextPreview, 80))} | calls=[${tools}] | results=[${results}]`;
	}).join('\n');
}
