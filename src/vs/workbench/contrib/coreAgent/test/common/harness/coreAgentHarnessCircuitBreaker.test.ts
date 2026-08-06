/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { CoreAgentRepeatedToolFailureTracker, computeToolFailureSignature } from '../../../common/harness/coreAgentHarnessCircuitBreaker.js';

suite('CoreAgent harness circuit breaker', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('computeToolFailureSignature is stable for same inputs', () => {
		const a = computeToolFailureSignature('grep_search', {}, 'Missing required parameter "query".');
		const b = computeToolFailureSignature('grep_search', {}, 'Missing required parameter "query".');
		assert.strictEqual(a, b);
	});

	test('computeToolFailureSignature differs for different parameters', () => {
		const a = computeToolFailureSignature('grep_search', {}, 'error');
		const b = computeToolFailureSignature('grep_search', { query: 'x' }, 'error');
		assert.notStrictEqual(a, b);
	});

	test('tracker trips after repeated identical failures', () => {
		const tracker = new CoreAgentRepeatedToolFailureTracker(3);
		assert.strictEqual(tracker.recordFailure('grep_search', {}, 'Missing query'), false);
		assert.strictEqual(tracker.recordFailure('grep_search', {}, 'Missing query'), false);
		assert.strictEqual(tracker.recordFailure('grep_search', {}, 'Missing query'), true);
	});
});
