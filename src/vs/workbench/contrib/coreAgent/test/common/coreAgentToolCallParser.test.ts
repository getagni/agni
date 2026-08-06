/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import {
	normalizeToolCallItem,
	OpenAiStreamingToolCallAccumulator,
	parseToolCallDeltas,
	parseToolCalls,
	replaySseToolCalls,
} from '../../common/coreAgentToolCallParser.js';

suite('CoreAgent toolCallParser', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('parseToolCalls handles OpenAI standard string arguments', () => {
		const calls = parseToolCalls([{
			id: 'call_1',
			type: 'function',
			function: { name: 'read_file', arguments: '{"filePath":"a.ts"}' },
		}]);
		assert.strictEqual(calls.length, 1);
		assert.strictEqual(calls[0]?.function.name, 'read_file');
		assert.deepStrictEqual(JSON.parse(calls[0]!.function.arguments), { filePath: 'a.ts' });
	});

	test('parseToolCalls handles object-style arguments', () => {
		const calls = parseToolCalls([{
			id: 'call_1',
			type: 'function',
			function: { name: 'grep_search', arguments: { query: 'CoreAgentHarness' } },
		}]);
		assert.deepStrictEqual(JSON.parse(calls[0]!.function.arguments), { query: 'CoreAgentHarness' });
	});

	test('parseToolCalls handles Anthropic-style function.input', () => {
		const calls = parseToolCalls([{
			id: 'call_1',
			type: 'function',
			function: { name: 'grep_search', input: { query: 'trail' } },
		}]);
		assert.deepStrictEqual(JSON.parse(calls[0]!.function.arguments), { query: 'trail' });
	});

	test('parseToolCalls handles top-level name and arguments', () => {
		const calls = parseToolCalls([{
			id: 'call_1',
			name: 'grep_search',
			arguments: { query: 'hiking' },
		}]);
		assert.strictEqual(calls[0]?.function.name, 'grep_search');
		assert.deepStrictEqual(JSON.parse(calls[0]!.function.arguments), { query: 'hiking' });
	});

	test('parseToolCalls synthesizes id when missing', () => {
		const calls = parseToolCalls([{
			function: { name: 'grep_search', arguments: '{"query":"x"}' },
		}]);
		assert.strictEqual(calls[0]?.id, 'coreagent_call_1');
	});

	test('parseToolCallDeltas handles partial args-only delta', () => {
		const deltas = parseToolCallDeltas([{
			index: 0,
			function: { arguments: '{"query"' },
		}]);
		assert.strictEqual(deltas.length, 1);
		assert.strictEqual(deltas[0]?.function?.arguments, '{"query"');
	});

	test('normalizeToolCallItem resolves tool_call_id alias', () => {
		const delta = normalizeToolCallItem({
			tool_call_id: 'call_abc',
			function: { name: 'grep_search', arguments: '{}' },
		}, 0);
		assert.strictEqual(delta?.id, 'call_abc');
	});

	test('OpenAiStreamingToolCallAccumulator merges incremental and cumulative object args', () => {
		const accumulator = new OpenAiStreamingToolCallAccumulator();
		accumulator.applyDeltas([{ index: 0, id: 'call_1', function: { name: 'grep_search', arguments: '{"query":"hiking"}' } }]);
		accumulator.applyDeltas([{ index: 0, function: { arguments: '{"query":"hiking"}' } }]);
		const calls = accumulator.getCompletedToolCalls();
		assert.deepStrictEqual(JSON.parse(calls[0]!.function.arguments), { query: 'hiking' });
	});

	test('getAccumulatedDebugState exposes in-progress tool call args', () => {
		const accumulator = new OpenAiStreamingToolCallAccumulator();
		accumulator.applyDeltas([{ index: 0, id: 'call_1', function: { name: 'grep_search', arguments: '{"query"' } }]);
		const state = accumulator.getAccumulatedDebugState();
		assert.strictEqual(state.length, 1);
		assert.strictEqual(state[0]?.name, 'grep_search');
		assert.strictEqual(state[0]?.arguments, '{"query"');
	});

	test('replaySseToolCalls merges args-only delta after name chunk', () => {
		const events = [
			'{"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","function":{"name":"grep_search","arguments":""}}]}}]}',
			'{"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"{\\"query\\":\\"hiking\\"}"}}]}}]}',
		];
		const calls = replaySseToolCalls(events);
		assert.deepStrictEqual(JSON.parse(calls[0]!.function.arguments), { query: 'hiking' });
	});

	test('getCompletedToolCalls warns on malformed JSON arguments', () => {
		const accumulator = new OpenAiStreamingToolCallAccumulator();
		accumulator.applyDeltas([{ index: 0, id: 'call_1', function: { name: 'grep_search', arguments: '{"query":' } }]);
		const warnings: string[] = [];
		const calls = accumulator.getCompletedToolCalls(message => warnings.push(message));
		assert.strictEqual(calls.length, 1);
		assert.strictEqual(warnings.length, 1);
		assert.match(warnings[0]!, /malformed tool call arguments/i);
	});
});
