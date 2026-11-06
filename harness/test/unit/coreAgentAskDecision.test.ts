/* Copyright (c) 2026 Agni. Licensed under the GNU Affero General Public License v3.0. */
import { AUTOPILOT_ASK_USER_RESPONSE } from '../../src/contracts.js';
import { suite, test } from 'node:test';
import assert from 'assert';
import { decideCoreAgentAskOutcome } from '../../src/harness/coreAgentAskDecision.js';

suite('CoreAgent ask decision', () => {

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
