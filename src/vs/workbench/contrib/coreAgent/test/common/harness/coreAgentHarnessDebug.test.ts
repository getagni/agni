/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { OpenAiStreamingToolCallAccumulator } from '../../../common/coreAgentToolCallParser.js';
import {
	extractFinishReasonFromSseDataLine,
	formatToolCallParseLogLine,
	summarizeOpenAiToolDefinitionsForLog,
} from '../../../common/harness/coreAgentHarnessDebug.js';

suite('CoreAgent harnessDebug', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('summarizeOpenAiToolDefinitionsForLog includes required fields', () => {
		const summary = summarizeOpenAiToolDefinitionsForLog([{
			type: 'function',
			function: {
				name: 'grep_search',
				description: 'search',
				parameters: { type: 'object', required: ['query'], properties: { query: { type: 'string' } } },
			},
		}]);
		assert.match(summary, /grep_search\(required=\[query\]\)/);
	});

	test('formatToolCallParseLogLine summarizes accumulated tool args', () => {
		const accumulator = new OpenAiStreamingToolCallAccumulator();
		accumulator.applyDeltas([{ index: 0, id: 'call_1', function: { name: 'grep_search', arguments: '{"query":"hiking"}' } }]);
		const line = formatToolCallParseLogLine(3, 1, accumulator.getAccumulatedDebugState());
		assert.match(line, /\[CoreAgent\]\[parse\] sse#3 deltaToolCalls=1/);
		assert.match(line, /grep_search/);
		assert.match(line, /hiking/);
	});

	test('extractFinishReasonFromSseDataLine reads finish_reason', () => {
		const data = JSON.stringify({ choices: [{ finish_reason: 'tool_calls' }] });
		assert.strictEqual(extractFinishReasonFromSseDataLine(data), 'tool_calls');
	});
});
