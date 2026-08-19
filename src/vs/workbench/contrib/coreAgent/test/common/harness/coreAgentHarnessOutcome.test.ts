import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { CoreAgentHarnessOutcomeCollector, computeDuplicateCallRate, signatureForToolCall, summarizeStructuredOutcome } from '../../../common/harness/coreAgentHarnessOutcome.js';
import { CoreAgentHarnessStopReason } from '../../../common/harness/coreAgentHarnessTypes.js';

suite('CoreAgent harness outcomes', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('duplicate-call rate counts repeated signatures', () => {
		const calls = [
			{ name: 'read_file', toolCallId: '1', parameters: { filePath: 'a.ts' }, signature: signatureForToolCall('read_file', { filePath: 'a.ts' }) },
			{ name: 'read_file', toolCallId: '2', parameters: { filePath: 'a.ts' }, signature: signatureForToolCall('read_file', { filePath: 'a.ts' }) },
			{ name: 'grep_search', toolCallId: '3', parameters: { query: 'x' }, signature: signatureForToolCall('grep_search', { query: 'x' }) },
		];
		assert.strictEqual(computeDuplicateCallRate(calls), 1 / 3);
	});

	test('collector records batches, errors, mutations, and stop reason', () => {
		const collector = new CoreAgentHarnessOutcomeCollector();
		collector.addNormalizedCall({
			name: 'replace_string_in_file',
			toolCallId: 'w1',
			parameters: { filePath: 'a.ts' },
			signature: signatureForToolCall('replace_string_in_file', { filePath: 'a.ts' }),
			mutating: true,
		});
		collector.addMutation({ path: 'a.ts', toolCallId: 'w1' });
		collector.addError({ message: 'boom', toolCallId: 'w1', toolName: 'replace_string_in_file' });
		collector.addEvidence({ toolCallId: 't1', summary: 'tests passed' });
		collector.addIteration({
			iteration: 0,
			responseTextPreview: 'editing',
			toolCalls: [{ name: 'replace_string_in_file', toolCallId: 'w1', parameters: { filePath: 'a.ts' } }],
			toolResults: [{ toolCallId: 'w1', preview: 'updated', isError: false }],
		});
		collector.setApproximateContextTokens(1200);
		const outcome = collector.finish(CoreAgentHarnessStopReason.CompletedVerified);
		assert.strictEqual(outcome.iterations, 1);
		assert.strictEqual(outcome.batches, 1);
		assert.strictEqual(outcome.mutations.length, 1);
		assert.strictEqual(outcome.errors.length, 1);
		assert.strictEqual(outcome.verificationEvidence.length, 1);
		assert.match(summarizeStructuredOutcome(outcome), /stop=completed_verified/);
		assert.match(summarizeStructuredOutcome(outcome), /tokens~=1200/);
	});
});
