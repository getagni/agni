/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { coalesceStreamingTextChunk, extractTextFromChatCompletionJson, extractTextFromSseDataLine, foldStreamingTextChunks } from '../../electron-browser/openAiChatCompletions.js';

suite('CoreAgent openAiChatCompletions', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('extractTextFromChatCompletionJson parses message content', () => {
		const body = JSON.stringify({
			choices: [{ message: { content: 'Hello from core agent' } }],
		});
		assert.strictEqual(extractTextFromChatCompletionJson(body), 'Hello from core agent');
	});

	test('extractTextFromSseDataLine parses SSE data payload', () => {
		const data = JSON.stringify({
			choices: [{ delta: { content: 'Hi' } }],
		});
		assert.strictEqual(extractTextFromSseDataLine(data), 'Hi');
		assert.strictEqual(extractTextFromSseDataLine('[DONE]'), '');
	});

	test('coalesceStreamingTextChunk handles deltas and cumulative chunks', () => {
		let acc = '';
		let r = coalesceStreamingTextChunk(acc, 'Hello');
		assert.strictEqual(r.delta, 'Hello');
		acc = r.accumulated;

		r = coalesceStreamingTextChunk(acc, 'Hello world');
		assert.strictEqual(r.delta, ' world');
		assert.strictEqual(r.accumulated, 'Hello world');

		r = coalesceStreamingTextChunk(acc, '!');
		assert.strictEqual(r.delta, '!');
		assert.strictEqual(r.accumulated, 'Hello world!');
	});

	test('foldStreamingTextChunks collapses cumulative SSE pieces', () => {
		assert.strictEqual(
			foldStreamingTextChunks(['Hello', 'Hello world', 'Hello world!']),
			'Hello world!',
		);
	});
});
