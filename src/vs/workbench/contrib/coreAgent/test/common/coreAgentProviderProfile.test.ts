/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { resolveCoreAgentApiModelId, stripOpenRouterRoutingSuffix } from '../../../../services/chat/common/coreAgentMode.js';
import { resolveCoreAgentProviderProfile } from '../../common/coreAgentProviderProfile.js';
import { buildChatCompletionsRequestBody } from '../../common/openAiChatCompletions.js';

suite('CoreAgent providerProfile', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('resolveCoreAgentProviderProfile matches GLM models', () => {
		assert.strictEqual(resolveCoreAgentProviderProfile('z-ai/glm-4.7').id, 'openrouter-glm');
		assert.strictEqual(resolveCoreAgentProviderProfile('glm-4-flash').id, 'openrouter-glm');
	});

	test('resolveCoreAgentProviderProfile matches OpenAI models', () => {
		assert.strictEqual(resolveCoreAgentProviderProfile('gpt-4o-mini').id, 'openai-default');
		assert.strictEqual(resolveCoreAgentProviderProfile('openai/gpt-4o').id, 'openai-default');
	});

	test('resolveCoreAgentProviderProfile falls back to generic', () => {
		assert.strictEqual(resolveCoreAgentProviderProfile('some-other-model').id, 'generic-openai');
	});

	test('buildChatCompletionsRequestBody applies GLM parallel_tool_calls=false', () => {
		const profile = resolveCoreAgentProviderProfile('z-ai/glm-4.7');
		const body = JSON.parse(buildChatCompletionsRequestBody('z-ai/glm-4.7', [{ role: 'user', content: 'hi' }], true, {
			tools: [{ type: 'function', function: { name: 'grep_search', description: 'search', parameters: { type: 'object', properties: {} } } }],
		}, profile));
		assert.strictEqual(body.parallel_tool_calls, false);
	});

	test('resolveCoreAgentApiModelId appends :floor for OpenRouter GLM models', () => {
		assert.strictEqual(resolveCoreAgentApiModelId('z-ai/glm-4.7', 'openrouter-glm'), 'z-ai/glm-4.7:floor');
		assert.strictEqual(resolveCoreAgentApiModelId('z-ai/glm-4.7:floor', 'openrouter-glm'), 'z-ai/glm-4.7:floor');
		assert.strictEqual(resolveCoreAgentApiModelId('gpt-4o-mini', 'openai-default'), 'gpt-4o-mini');
	});

	test('stripOpenRouterRoutingSuffix removes routing suffixes', () => {
		assert.strictEqual(stripOpenRouterRoutingSuffix('z-ai/glm-4.7:floor'), 'z-ai/glm-4.7');
		assert.strictEqual(stripOpenRouterRoutingSuffix('meta-llama/llama:nitro'), 'meta-llama/llama');
		assert.strictEqual(stripOpenRouterRoutingSuffix('model:free'), 'model');
	});
});
