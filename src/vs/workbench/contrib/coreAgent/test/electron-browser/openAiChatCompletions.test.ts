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
});
