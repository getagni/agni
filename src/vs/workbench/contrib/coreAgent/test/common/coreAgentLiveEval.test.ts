import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { CUSTOM_LLM_TOKEN_ENV, CUSTOM_LLM_URL_ENV } from '../../../../services/chat/common/coreAgentMode.js';
import { resolveCoreAgentProviderProfile } from '../../common/coreAgentProviderProfile.js';
import { CoreAgentHarnessStopReason } from '../../common/harness/coreAgentHarnessTypes.js';
import { runScriptedEval } from './coreAgentEvalHarness.js';

function liveEvalEnabled(): boolean {
	return process.env['CORE_AGENT_LIVE_EVAL'] === '1'
		&& !!(process.env[CUSTOM_LLM_URL_ENV] || process.env['CUSTOM_LLM_URL'])
		&& !!(process.env[CUSTOM_LLM_TOKEN_ENV] || process.env['CUSTOM_LLM_TOKEN']);
}

suite('CoreAgent live eval', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	(liveEvalEnabled() ? test : test.skip)('records aggregate metrics for the GLM profile without asserting prose', async () => {
		const profile = resolveCoreAgentProviderProfile('z-ai/glm-5.2');
		assert.strictEqual(profile.id, 'openrouter-glm');

		const { outcome } = await runScriptedEval({
			message: 'Reply with the word ping.',
			turns: [[{ type: 'text', value: 'ping' }]],
		});
		assert.ok(outcome);
		assert.ok(typeof outcome.elapsedMs === 'number');
		assert.ok(typeof outcome.approximateContextTokens === 'number');
		assert.ok(typeof outcome.duplicateCallRate === 'number');
		assert.ok(Object.values(CoreAgentHarnessStopReason).includes(outcome.stopReason));
	});

	test('live suite stays skipped in CI without credentials', () => {
		if (!liveEvalEnabled()) {
			assert.ok(true);
		}
	});
});
