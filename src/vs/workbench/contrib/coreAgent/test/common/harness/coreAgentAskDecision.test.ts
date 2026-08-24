import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { AUTOPILOT_ASK_USER_RESPONSE } from '../../../../chat/common/tools/builtinTools/askQuestionsTool.js';
import { decideCoreAgentAskOutcome } from '../../../common/harness/coreAgentAskDecision.js';

suite('CoreAgent ask decision', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('Stop here is stop', () => {
		assert.strictEqual(decideCoreAgentAskOutcome(JSON.stringify({
			answers: { Stuck: { selected: ['Stop here'], freeText: null, skipped: false } },
		})), 'stop');
	});

	test('Continue is continue', () => {
		assert.strictEqual(decideCoreAgentAskOutcome(JSON.stringify({
			answers: { 'Continue?': { selected: ['Continue'], freeText: null, skipped: false } },
		})), 'continue');
	});

	test('skipped and autopilot are continue', () => {
		assert.strictEqual(decideCoreAgentAskOutcome(JSON.stringify({
			answers: { Stuck: { selected: [], freeText: null, skipped: true } },
		})), 'continue');
		assert.strictEqual(decideCoreAgentAskOutcome(AUTOPILOT_ASK_USER_RESPONSE), 'continue');
	});

	test('Change approach is continue', () => {
		assert.strictEqual(decideCoreAgentAskOutcome(JSON.stringify({
			answers: { Stuck: { selected: ['Change approach'], freeText: null, skipped: false } },
		})), 'continue');
	});
});
