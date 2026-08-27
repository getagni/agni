/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import {
	buildChatCompletionsRequestBody,
	coalesceStreamingTextChunk,
	extractPartsFromChatCompletionJson,
	extractTextFromChatCompletionJson,
	extractTextFromSseDataLine,
	foldStreamingTextChunks,
	openAiToolCallsToChatParts,
	OpenAiStreamingToolCallAccumulator,
	parseToolCallDeltas,
	resolveToolIdFromOpenAiName,
	toOpenAiMessages,
	toOpenAiToolDefinitions,
} from '../../common/openAiChatCompletions.js';
import { ChatMessageRole } from '../../../chat/common/languageModels.js';
import { CORE_AGENT_READ_FILE_TOOL_ID } from '../../common/coreAgentConstants.js';

suite('CoreAgent openAiChatCompletions', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('extractTextFromChatCompletionJson parses message content', () => {
		const body = JSON.stringify({
			choices: [{ message: { content: 'Hello from core agent' } }],
		});
		assert.strictEqual(extractTextFromChatCompletionJson(body), 'Hello from core agent');
	});

	test('extractPartsFromChatCompletionJson keeps reasoning_content off the text channel', () => {
		const body = JSON.stringify({
			choices: [{
				message: {
					content: 'Looking at the harness.',
					reasoning_content: 'I should inspect coreAgentHarness next.',
				},
			}],
		});
		const parts = extractPartsFromChatCompletionJson(body);
		assert.strictEqual(parts.text, 'Looking at the harness.');
		assert.strictEqual(parts.reasoning, 'I should inspect coreAgentHarness next.');
	});

	test('extractPartsFromChatCompletionJson reads delta.reasoning and delta.reasoning_content', () => {
		const reasoningDelta = JSON.stringify({
			choices: [{ delta: { reasoning_content: 'step one' } }],
		});
		assert.strictEqual(extractPartsFromChatCompletionJson(reasoningDelta).reasoning, 'step one');
		assert.strictEqual(extractPartsFromChatCompletionJson(reasoningDelta).text, '');

		const aliasDelta = JSON.stringify({
			choices: [{ delta: { reasoning: 'step two', content: null } }],
		});
		assert.strictEqual(extractPartsFromChatCompletionJson(aliasDelta).reasoning, 'step two');
		assert.strictEqual(extractPartsFromChatCompletionJson(aliasDelta).text, '');
	});

	test('extractPartsFromChatCompletionJson parses tool calls', () => {
		const body = JSON.stringify({
			choices: [{
				message: {
					content: '',
					tool_calls: [{
						id: 'call_1',
						type: 'function',
						function: { name: 'read_file', arguments: '{"filePath":"a.ts"}' },
					}],
				},
			}],
		});
		const parts = extractPartsFromChatCompletionJson(body);
		assert.strictEqual(parts.text, '');
		assert.strictEqual(parts.toolCalls.length, 1);
		assert.strictEqual(parts.toolCalls[0]?.function.name, 'read_file');
	});

	test('extractPartsFromChatCompletionJson parses object-style tool arguments', () => {
		const body = JSON.stringify({
			choices: [{
				message: {
					content: '',
					tool_calls: [{
						id: 'call_1',
						type: 'function',
						function: { name: 'grep_search', arguments: { query: 'CoreAgentHarness' } },
					}],
				},
			}],
		});
		const parts = extractPartsFromChatCompletionJson(body);
		const chatParts = openAiToolCallsToChatParts(parts.toolCalls);
		assert.strictEqual(chatParts[0]?.type, 'tool_use');
		assert.deepStrictEqual(chatParts[0]?.parameters, { query: 'CoreAgentHarness' });
	});

	test('toOpenAiMessages serializes tool_use and tool_result', () => {
		const messages = toOpenAiMessages([
			{
				role: ChatMessageRole.Assistant,
				content: [
					{ type: 'text', value: 'Reading file' },
					{ type: 'tool_use', name: 'read_file', toolCallId: 'call_1', parameters: { filePath: 'a.ts' } },
				],
			},
			{
				role: ChatMessageRole.User,
				content: [{ type: 'tool_result', toolCallId: 'call_1', value: [{ type: 'text', value: 'file contents' }] }],
			},
		]);
		assert.strictEqual(messages.length, 2);
		assert.strictEqual(messages[0]?.role, 'assistant');
		assert.strictEqual(messages[0]?.tool_calls?.[0]?.function.name, 'read_file');
		assert.strictEqual(messages[1]?.role, 'tool');
		assert.strictEqual(messages[1]?.content, 'file contents');
	});

	test('OpenAiStreamingToolCallAccumulator merges deltas', () => {
		const accumulator = new OpenAiStreamingToolCallAccumulator();
		accumulator.applyDeltas([{ index: 0, id: 'call_1', function: { name: 'read_file', arguments: '{"file' } }]);
		accumulator.applyDeltas([{ index: 0, function: { arguments: 'Path":"a.ts"}' } }]);
		const calls = accumulator.getCompletedToolCalls();
		assert.strictEqual(calls.length, 1);
		assert.strictEqual(calls[0]?.function.name, 'read_file');
	});

	test('resolveToolIdFromOpenAiName maps reference names', () => {
		const tools = [{ id: CORE_AGENT_READ_FILE_TOOL_ID, toolReferenceName: 'read_file' }];
		assert.strictEqual(resolveToolIdFromOpenAiName('read_file', tools), CORE_AGENT_READ_FILE_TOOL_ID);
	});

	test('toOpenAiToolDefinitions uses reference names', () => {
		const defs = toOpenAiToolDefinitions([{
			id: CORE_AGENT_READ_FILE_TOOL_ID,
			toolReferenceName: 'read_file',
			modelDescription: 'read',
			displayName: 'Read',
		}]);
		assert.strictEqual(defs[0]?.function.name, 'read_file');
	});

	test('buildChatCompletionsRequestBody includes tools when provided', () => {
		const body = JSON.parse(buildChatCompletionsRequestBody('model', [{ role: 'user', content: 'hi' }], false, {
			tools: [{ type: 'function', function: { name: 'read_file', description: 'read', parameters: { type: 'object', properties: {} } } }],
		}));
		assert.ok(Array.isArray(body.tools));
		assert.strictEqual(body.tool_choice, 'auto');
	});

	test('extractTextFromSseDataLine parses SSE data payload', () => {
		const data = JSON.stringify({
			choices: [{ delta: { content: 'Hi' } }],
		});
		assert.strictEqual(extractTextFromSseDataLine(data), 'Hi');
		assert.strictEqual(extractTextFromSseDataLine('[DONE]'), '');
	});

	test('openAiToolCallsToChatParts converts tool calls', () => {
		const parts = openAiToolCallsToChatParts([{
			id: 'call_1',
			type: 'function',
			function: { name: 'grep_search', arguments: '{"query":"foo"}' },
		}]);
		assert.strictEqual(parts.length, 1);
		assert.strictEqual(parts[0]?.type, 'tool_use');
		assert.strictEqual(parts[0]?.name, 'grep_search');
	});

	test('parseToolCallDeltas defaults missing index to array position', () => {
		const deltas = parseToolCallDeltas([{ id: 'call_1', function: { name: 'grep_search', arguments: '{"query":"x"}' } }]);
		assert.strictEqual(deltas.length, 1);
		assert.strictEqual(deltas[0]?.index, 0);
		assert.strictEqual(deltas[0]?.function?.name, 'grep_search');
	});

	test('parseToolCallDeltas preserves object-style arguments', () => {
		const deltas = parseToolCallDeltas([{
			index: 0,
			id: 'call_1',
			function: { name: 'grep_search', arguments: { query: 'hiking' } },
		}]);
		const accumulator = new OpenAiStreamingToolCallAccumulator();
		accumulator.applyDeltas(deltas);
		const calls = accumulator.getCompletedToolCalls();
		assert.strictEqual(calls.length, 1);
		assert.deepStrictEqual(JSON.parse(calls[0]!.function.arguments), { query: 'hiking' });
	});

	test('parseToolCallDeltas preserves function.input arguments', () => {
		const deltas = parseToolCallDeltas([{
			index: 0,
			id: 'call_1',
			function: { name: 'grep_search', input: { query: 'trail' } },
		}]);
		assert.strictEqual(deltas[0]?.function?.arguments, '{"query":"trail"}');
	});

	test('coalesceStreamingTextChunk handles deltas and cumulative chunks', () => {
		let acc = '';
		let r = coalesceStreamingTextChunk(acc, 'Hello');
		assert.strictEqual(r.delta, 'Hello');
		acc = r.accumulated;

		r = coalesceStreamingTextChunk(acc, 'Hello world');
		assert.strictEqual(r.delta, ' world');
		assert.strictEqual(r.accumulated, 'Hello world');
		acc = r.accumulated;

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
