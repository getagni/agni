/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IChatResponseToolUsePart } from '../../../chat/common/languageModels.js';
import { OpenAiChatMessage } from '../openAiChatCompletions.js';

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

export function formatHarnessIterationTrace(trace: readonly ICoreAgentHarnessIterationLog[]): string {
	return trace.map(entry => {
		const tools = entry.toolCalls.map(call =>
			`${call.name}(id=${call.toolCallId}, params=${JSON.stringify(call.parameters)})`).join('; ') || '(none)';
		const results = entry.toolResults.map(result =>
			`${result.toolCallId}:${result.isError ? 'ERR' : 'OK'} ${truncateForCoreAgentLog(result.preview, 120)}`).join('; ') || '(none)';
		return `#${entry.iteration + 1} text=${JSON.stringify(truncateForCoreAgentLog(entry.responseTextPreview, 80))} | calls=[${tools}] | results=[${results}]`;
	}).join('\n');
}
