/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Agni. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0. See LICENSE.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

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

const TOOL_ARGUMENT_KEYS = ['arguments', 'input', 'parameters'] as const;

export function serializeToolCallArguments(args: unknown): string {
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

export function extractToolCallArguments(source: object): string | undefined {
	const record = source as Record<string, unknown>;
	for (const key of TOOL_ARGUMENT_KEYS) {
		const value = record[key];
		if (value !== undefined && value !== null) {
			return serializeToolCallArguments(value);
		}
	}
	return undefined;
}

export function synthesizeToolCallId(index: number): string {
	return `coreagent_call_${index + 1}`;
}

/** Normalize a single provider tool-call item (streaming delta or complete call). */
export function normalizeToolCallItem(item: unknown, fallbackIndex: number): OpenAiToolCallDelta | undefined {
	if (!item || typeof item !== 'object') {
		return undefined;
	}
	const record = item as Record<string, unknown>;
	const index = typeof record.index === 'number' ? record.index : fallbackIndex;
	const id = typeof record.id === 'string' ? record.id
		: typeof record.tool_call_id === 'string' ? record.tool_call_id
			: undefined;

	let name: string | undefined;
	let argumentsValue: string | undefined;

	const fn = record.function;
	if (fn && typeof fn === 'object') {
		const fnRecord = fn as Record<string, unknown>;
		if (typeof fnRecord.name === 'string') {
			name = fnRecord.name;
		} else if (typeof fnRecord.tool_name === 'string') {
			name = fnRecord.tool_name;
		}
		const fnArgs = extractToolCallArguments(fn as object);
		if (fnArgs !== undefined) {
			argumentsValue = fnArgs;
		}
	}

	if (typeof record.name === 'string') {
		name = record.name;
	}

	const topLevelArgs = extractToolCallArguments(record);
	if (topLevelArgs !== undefined) {
		argumentsValue = topLevelArgs;
	}

	if (!id && !name && argumentsValue === undefined) {
		return undefined;
	}

	return {
		index,
		id,
		type: record.type === 'function' ? 'function' : undefined,
		function: name !== undefined || argumentsValue !== undefined ? {
			name,
			arguments: argumentsValue,
		} : undefined,
	};
}

export function parseToolCallDeltas(raw: unknown): OpenAiToolCallDelta[] {
	if (!Array.isArray(raw)) {
		return [];
	}
	const result: OpenAiToolCallDelta[] = [];
	for (let i = 0; i < raw.length; i++) {
		const delta = normalizeToolCallItem(raw[i], result.length);
		if (delta) {
			result.push(delta);
		}
	}
	return result;
}

export function parseToolCalls(raw: unknown): OpenAiToolCall[] {
	if (!Array.isArray(raw)) {
		return [];
	}
	const result: OpenAiToolCall[] = [];
	for (let i = 0; i < raw.length; i++) {
		const delta = normalizeToolCallItem(raw[i], i);
		if (!delta?.function?.name) {
			continue;
		}
		result.push({
			id: delta.id ?? synthesizeToolCallId(delta.index),
			type: 'function',
			function: {
				name: delta.function.name,
				arguments: delta.function.arguments ?? '{}',
			},
		});
	}
	return result;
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

	getAccumulatedDebugState(): { index: number; id?: string; name?: string; arguments: string }[] {
		return [...this._calls.keys()].sort((a, b) => a - b).map(index => {
			const entry = this._calls.get(index)!;
			return {
				index,
				id: entry.id,
				name: entry.name,
				arguments: entry.arguments,
			};
		});
	}

	getCompletedToolCalls(warn?: (message: string) => void): OpenAiToolCall[] {
		const result: OpenAiToolCall[] = [];
		for (const index of [...this._calls.keys()].sort((a, b) => a - b)) {
			const entry = this._calls.get(index)!;
			if (!entry.id || !entry.name) {
				continue;
			}
			const argumentsValue = entry.arguments || '{}';
			if (argumentsValue !== '{}' && argumentsValue.length > 0) {
				try {
					JSON.parse(argumentsValue);
				} catch {
					warn?.(`[CoreAgent][parse] malformed tool call arguments for ${entry.name} (index ${index}): ${argumentsValue.slice(0, 200)}`);
				}
			}
			result.push({
				id: entry.id,
				type: 'function',
				function: {
					name: entry.name,
					arguments: argumentsValue,
				},
			});
		}
		return result;
	}
}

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

export function replaySseToolCalls(events: readonly string[]): OpenAiToolCall[] {
	const accumulator = new OpenAiStreamingToolCallAccumulator();
	for (const event of events) {
		applySseToolCallsFromDataLine(event, accumulator);
	}
	return accumulator.getCompletedToolCalls();
}
