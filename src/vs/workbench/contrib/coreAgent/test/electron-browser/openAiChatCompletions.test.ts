/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { VSBuffer, type VSBufferReadableStream } from '../../../../../base/common/buffer.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import {
	coalesceStreamingTextChunk,
	foldStreamingTextChunks,
	OpenAiStreamingToolCallAccumulator,
	replaySseToolCalls,
	splitSseChunk,
} from '../../common/openAiChatCompletions.js';
import { createStreamingSseLanguageModelResponse } from '../../electron-browser/openAiChatCompletions.js';

function createReadableStream(chunks: string[]): VSBufferReadableStream {
	const listeners: {
		data?: (data: VSBuffer) => void;
		end?: () => void;
		error?: (err: Error) => void;
	} = {};
	let index = 0;

	return {
		on(event: 'data' | 'error' | 'end', fn: ((data: VSBuffer) => void) | ((err: Error) => void) | (() => void)): void {
			if (event === 'data') {
				listeners.data = fn as (data: VSBuffer) => void;
			} else if (event === 'end') {
				listeners.end = fn as () => void;
			} else if (event === 'error') {
				listeners.error = fn as (err: Error) => void;
			}
			if (event === 'data' && index === 0) {
				queueMicrotask(() => {
					for (; index < chunks.length; index++) {
						listeners.data?.(VSBuffer.fromString(chunks[index]!));
					}
					listeners.end?.();
				});
			}
		},
	} as VSBufferReadableStream;
}

suite('openAiChatCompletions', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('splitSseChunk splits complete lines and keeps remainder', () => {
		const [lines, remainder] = splitSseChunk('data: one\n: comment\ndata: two\npartial');
		assert.deepStrictEqual(lines, ['data: one', ': comment', 'data: two']);
		assert.strictEqual(remainder, 'partial');
	});

	test('coalesceStreamingTextChunk handles deltas and cumulative chunks', () => {
		let acc = '';
		let r = coalesceStreamingTextChunk(acc, 'Hello');
		acc = r.accumulated;
		assert.strictEqual(r.delta, 'Hello');

		r = coalesceStreamingTextChunk(acc, 'Hello world');
		acc = r.accumulated;
		assert.strictEqual(r.delta, ' world');

		r = coalesceStreamingTextChunk(acc, '!');
		acc = r.accumulated;
		assert.strictEqual(r.delta, '!');
		assert.strictEqual(acc, 'Hello world!');
	});

	test('foldStreamingTextChunks folds mixed chunk styles', () => {
		assert.strictEqual(foldStreamingTextChunks(['Hello', 'Hello world', '!']), 'Hello world!');
	});

	test('createStreamingSseLanguageModelResponse yields deltas incrementally', async () => {
		const sse = [
			'data: {"choices":[{"delta":{"content":"Hel"}}]}\n\n',
			'data: {"choices":[{"delta":{"content":"Hello"}}]}\n\n',
			'data: {"choices":[{"delta":{"content":"Hello!"}}]}\n\n',
			'data: [DONE]\n',
		];
		const token = new CancellationTokenSource().token;
		const response = createStreamingSseLanguageModelResponse(createReadableStream(sse), token);

		const deltas: string[] = [];
		for await (const part of response.stream) {
			const chunks = Array.isArray(part) ? part : [part];
			for (const chunk of chunks) {
				if (chunk.type === 'text') {
					deltas.push(chunk.value);
				}
			}
		}
		await response.result;

		assert.deepStrictEqual(deltas, ['Hel', 'lo', '!']);
	});

	test('replaySseToolCalls merges args-only delta after name chunk', () => {
		const events = [
			'{"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","function":{"name":"grep_search","arguments":""}}]}}]}',
			'{"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"{\\"query\\":\\"hiking\\"}"}}]}}]}',
		];
		const calls = replaySseToolCalls(events);
		assert.strictEqual(calls.length, 1);
		assert.deepStrictEqual(JSON.parse(calls[0]!.function.arguments), { query: 'hiking' });
	});

	test('replaySseToolCalls handles incremental JSON string fragments', () => {
		const events = [
			'{"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","function":{"name":"grep_search","arguments":""}}]}}]}',
			'{"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"{\\"query\\":"}}]}}]}',
			'{"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\\"hiking\\"}"}}]}}]}',
		];
		const calls = replaySseToolCalls(events);
		assert.strictEqual(calls.length, 1);
		assert.deepStrictEqual(JSON.parse(calls[0]!.function.arguments), { query: 'hiking' });
	});

	test('replaySseToolCalls handles object-style arguments in delta', () => {
		const events = [
			'{"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","function":{"name":"grep_search","arguments":{"query":"hiking"}}}]}}]}',
		];
		const calls = replaySseToolCalls(events);
		assert.strictEqual(calls.length, 1);
		assert.deepStrictEqual(JSON.parse(calls[0]!.function.arguments), { query: 'hiking' });
	});

	test('replaySseToolCalls handles final message.tool_calls chunk', () => {
		const events = [
			'{"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","function":{"name":"grep_search","arguments":""}}]}}]}',
			'{"choices":[{"message":{"tool_calls":[{"id":"call_1","type":"function","function":{"name":"grep_search","arguments":"{\\"query\\":\\"hiking\\"}"}}]}}]}',
		];
		const calls = replaySseToolCalls(events);
		assert.strictEqual(calls.length, 1);
		assert.deepStrictEqual(JSON.parse(calls[0]!.function.arguments), { query: 'hiking' });
	});

	test('OpenAiStreamingToolCallAccumulator replaces cumulative object args', () => {
		const accumulator = new OpenAiStreamingToolCallAccumulator();
		accumulator.applyDeltas([{ index: 0, id: 'call_1', function: { name: 'grep_search', arguments: '{"query":"hiking"}' } }]);
		accumulator.applyDeltas([{ index: 0, function: { arguments: '{"query":"hiking"}' } }]);
		const calls = accumulator.getCompletedToolCalls();
		assert.strictEqual(calls.length, 1);
		assert.deepStrictEqual(JSON.parse(calls[0]!.function.arguments), { query: 'hiking' });
	});

	test('createStreamingSseLanguageModelResponse yields thinking deltas from reasoning_content', async () => {
		const sse = [
			'data: {"choices":[{"delta":{"reasoning_content":"Let "}}]}\n\n',
			'data: {"choices":[{"delta":{"reasoning_content":"Let me look."}}]}\n\n',
			'data: {"choices":[{"delta":{"content":"Reading the file."}}]}\n\n',
			'data: [DONE]\n',
		];
		const token = new CancellationTokenSource().token;
		const response = createStreamingSseLanguageModelResponse(createReadableStream(sse), token);

		const thinking: string[] = [];
		const text: string[] = [];
		for await (const part of response.stream) {
			const chunks = Array.isArray(part) ? part : [part];
			for (const chunk of chunks) {
				if (chunk.type === 'thinking') {
					thinking.push(typeof chunk.value === 'string' ? chunk.value : chunk.value.join(''));
				} else if (chunk.type === 'text') {
					text.push(chunk.value);
				}
			}
		}
		await response.result;

		assert.deepStrictEqual(thinking, ['Let ', 'me look.']);
		assert.deepStrictEqual(text, ['Reading the file.']);
	});

	test('createStreamingSseLanguageModelResponse yields tool_use with streamed args', async () => {
		const sse = [
			'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","function":{"name":"grep_search","arguments":""}}]}}]}\n\n',
			'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"{\\"query\\":\\"hiking\\"}"}}]}}]}\n\n',
			'data: [DONE]\n',
		];
		const token = new CancellationTokenSource().token;
		const response = createStreamingSseLanguageModelResponse(createReadableStream(sse), token);

		const toolUses: { name: string; parameters: unknown }[] = [];
		for await (const part of response.stream) {
			const chunks = Array.isArray(part) ? part : [part];
			for (const chunk of chunks) {
				if (chunk.type === 'tool_use') {
					toolUses.push({ name: chunk.name, parameters: chunk.parameters });
				}
			}
		}
		await response.result;

		assert.strictEqual(toolUses.length, 1);
		assert.strictEqual(toolUses[0]?.name, 'grep_search');
		assert.deepStrictEqual(toolUses[0]?.parameters, { query: 'hiking' });
	});
});
