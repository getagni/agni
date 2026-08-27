/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { CORE_AGENT_DEFAULT_MODEL_ID, resolveCoreAgentApiModelId, stripOpenRouterRoutingSuffix } from '../../../../services/chat/common/coreAgentMode.js';
import { ChatAgentLocation } from '../../../chat/common/constants.js';
import { CORE_AGENT_VENDOR } from '../../common/coreAgentConstants.js';
import { CORE_AGENT_DEFAULT_PROVIDER_ORDER, CORE_AGENT_SELECTABLE_MODELS, createCoreAgentLanguageModelInfos, resolveCoreAgentProviderOrder, resolveCoreAgentProviderProfile, resolveCoreAgentRequestProfile, toCoreAgentApiModelId } from '../../common/coreAgentProviderProfile.js';
import { buildChatCompletionsRequestBody } from '../../common/openAiChatCompletions.js';

suite('CoreAgent providerProfile', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('CORE_AGENT_DEFAULT_MODEL_ID is GLM 5.2', () => {
		assert.strictEqual(CORE_AGENT_DEFAULT_MODEL_ID, 'z-ai/glm-5.2');
	});

	test('resolveCoreAgentProviderProfile matches GLM models', () => {
		assert.strictEqual(resolveCoreAgentProviderProfile('z-ai/glm-5.2').id, 'openrouter-glm');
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

	test('buildChatCompletionsRequestBody enables parallel tool calls for OpenAI models', () => {
		const profile = resolveCoreAgentProviderProfile('gpt-4o');
		const body = JSON.parse(buildChatCompletionsRequestBody('gpt-4o', [{ role: 'user', content: 'hi' }], true, {
			tools: [{ type: 'function', function: { name: 'read_file', description: 'read', parameters: { type: 'object', properties: {} } } }],
		}, profile));
		assert.strictEqual(body.parallel_tool_calls, true);
		assert.strictEqual(body.max_parallel_tool_calls, 8);
	});

	test('buildChatCompletionsRequestBody enables parallel tool calls for GLM', () => {
		const profile = resolveCoreAgentProviderProfile('z-ai/glm-5.2');
		const body = JSON.parse(buildChatCompletionsRequestBody('z-ai/glm-5.2', [{ role: 'user', content: 'hi' }], true, {
			tools: [{ type: 'function', function: { name: 'grep_search', description: 'search', parameters: { type: 'object', properties: {} } } }],
		}, profile));
		assert.strictEqual(body.parallel_tool_calls, true);
		assert.strictEqual(body.max_parallel_tool_calls, 8);
	});

	test('resolveCoreAgentProviderOrder uses the setting list for a model', () => {
		assert.deepStrictEqual(
			resolveCoreAgentProviderOrder('openai/gpt-5.6-sol', { 'openai/gpt-5.6-sol': ['openai'] }),
			['openai'],
		);
	});

	test('resolveCoreAgentProviderOrder omits provider when the model has no list', () => {
		assert.strictEqual(resolveCoreAgentProviderOrder('anthropic/claude-opus-4.8', CORE_AGENT_DEFAULT_PROVIDER_ORDER), undefined);
		assert.strictEqual(resolveCoreAgentProviderOrder('z-ai/glm-5.2', { 'z-ai/glm-5.2': [] }), undefined);
		assert.strictEqual(resolveCoreAgentProviderOrder('z-ai/glm-5.2', { 'z-ai/glm-5.2': 'deepinfra' }), undefined);
		assert.strictEqual(resolveCoreAgentProviderOrder('z-ai/glm-5.2', undefined), undefined);
	});

	test('default GLM provider order is DeepInfra then CoreWeave', () => {
		assert.deepStrictEqual(CORE_AGENT_DEFAULT_PROVIDER_ORDER['z-ai/glm-5.2'], ['deepinfra', 'coreweave']);
		assert.deepStrictEqual(
			resolveCoreAgentProviderOrder('z-ai/glm-5.2', CORE_AGENT_DEFAULT_PROVIDER_ORDER),
			['deepinfra', 'coreweave'],
		);
	});

	test('buildChatCompletionsRequestBody prefers DeepInfra then CoreWeave for GLM when the setting has a list', () => {
		const profile = resolveCoreAgentRequestProfile('z-ai/glm-5.2', CORE_AGENT_DEFAULT_PROVIDER_ORDER);
		const body = JSON.parse(buildChatCompletionsRequestBody('z-ai/glm-5.2', [{ role: 'user', content: 'hi' }], true, undefined, profile));
		assert.deepStrictEqual(body.provider, { order: ['deepinfra', 'coreweave'] });
	});

	test('buildChatCompletionsRequestBody omits provider when the model has no list', () => {
		const profile = resolveCoreAgentRequestProfile('anthropic/claude-opus-4.8', CORE_AGENT_DEFAULT_PROVIDER_ORDER);
		const body = JSON.parse(buildChatCompletionsRequestBody('anthropic/claude-opus-4.8', [{ role: 'user', content: 'hi' }], true, undefined, profile));
		assert.strictEqual(body.provider, undefined);
	});

	test('GLM profile itself does not hardcode provider order', () => {
		assert.strictEqual(resolveCoreAgentProviderProfile('z-ai/glm-5.2').extraRequestFields?.provider, undefined);
	});

	test('GLM profile requests OpenRouter reasoning effort high', () => {
		assert.deepStrictEqual(resolveCoreAgentProviderProfile('z-ai/glm-5.2').extraRequestFields?.reasoning, { effort: 'high' });
	});

	test('buildChatCompletionsRequestBody enables OpenRouter reasoning high for GLM and keeps provider order', () => {
		const profile = resolveCoreAgentRequestProfile('z-ai/glm-5.2', CORE_AGENT_DEFAULT_PROVIDER_ORDER);
		const body = JSON.parse(buildChatCompletionsRequestBody('z-ai/glm-5.2', [{ role: 'user', content: 'hi' }], true, undefined, profile));
		assert.deepStrictEqual({ reasoning: body.reasoning, provider: body.provider }, {
			reasoning: { effort: 'high' },
			provider: { order: ['deepinfra', 'coreweave'] },
		});
	});

	test('buildChatCompletionsRequestBody omits reasoning for non-GLM models', () => {
		const opus = JSON.parse(buildChatCompletionsRequestBody('anthropic/claude-opus-4.8', [{ role: 'user', content: 'hi' }], true, undefined, resolveCoreAgentRequestProfile('anthropic/claude-opus-4.8', CORE_AGENT_DEFAULT_PROVIDER_ORDER)));
		const gpt = JSON.parse(buildChatCompletionsRequestBody('openai/gpt-5.6-sol', [{ role: 'user', content: 'hi' }], true, undefined, resolveCoreAgentRequestProfile('openai/gpt-5.6-sol', CORE_AGENT_DEFAULT_PROVIDER_ORDER)));
		assert.deepStrictEqual({ opus: opus.reasoning, gpt: gpt.reasoning }, { opus: undefined, gpt: undefined });
	});

	test('resolveCoreAgentApiModelId does not append :floor for OpenRouter GLM models', () => {
		assert.strictEqual(resolveCoreAgentApiModelId('z-ai/glm-5.2', 'openrouter-glm'), 'z-ai/glm-5.2');
		assert.strictEqual(resolveCoreAgentApiModelId('z-ai/glm-5.2:floor', 'openrouter-glm'), 'z-ai/glm-5.2');
		assert.strictEqual(resolveCoreAgentApiModelId('gpt-4o-mini', 'openai-default'), 'gpt-4o-mini');
	});

	test('stripOpenRouterRoutingSuffix removes routing suffixes', () => {
		assert.strictEqual(stripOpenRouterRoutingSuffix('z-ai/glm-4.7:floor'), 'z-ai/glm-4.7');
		assert.strictEqual(stripOpenRouterRoutingSuffix('meta-llama/llama:nitro'), 'meta-llama/llama');
		assert.strictEqual(stripOpenRouterRoutingSuffix('model:free'), 'model');
	});

	test('catalog is Opus 4.8, GPT 5.6 Sol, and GLM 5.2 with GLM as default', () => {
		assert.deepStrictEqual(CORE_AGENT_SELECTABLE_MODELS.map(model => ({ id: model.id, name: model.name, isDefault: !!model.isDefault })), [
			{ id: 'anthropic/claude-opus-4.8', name: 'Opus 4.8', isDefault: false },
			{ id: 'openai/gpt-5.6-sol', name: 'GPT 5.6 Sol', isDefault: false },
			{ id: CORE_AGENT_DEFAULT_MODEL_ID, name: 'GLM 5.2', isDefault: true },
		]);
	});

	test('createCoreAgentLanguageModelInfos registers picker names and GLM as the Chat default', () => {
		const infos = createCoreAgentLanguageModelInfos();
		assert.deepStrictEqual(infos.map(info => ({
			identifier: info.identifier,
			id: info.metadata.id,
			name: info.metadata.name,
			isDefault: !!info.metadata.isDefaultForLocation[ChatAgentLocation.Chat],
			selectable: info.metadata.isUserSelectable,
		})), [
			{ identifier: `${CORE_AGENT_VENDOR}/anthropic/claude-opus-4.8`, id: 'anthropic/claude-opus-4.8', name: 'Opus 4.8', isDefault: false, selectable: true },
			{ identifier: `${CORE_AGENT_VENDOR}/openai/gpt-5.6-sol`, id: 'openai/gpt-5.6-sol', name: 'GPT 5.6 Sol', isDefault: false, selectable: true },
			{ identifier: `${CORE_AGENT_VENDOR}/${CORE_AGENT_DEFAULT_MODEL_ID}`, id: CORE_AGENT_DEFAULT_MODEL_ID, name: 'GLM 5.2', isDefault: true, selectable: true },
		]);
	});

	test('toCoreAgentApiModelId strips the core-agent vendor prefix only', () => {
		assert.strictEqual(toCoreAgentApiModelId(`${CORE_AGENT_VENDOR}/z-ai/glm-5.2`), 'z-ai/glm-5.2');
		assert.strictEqual(toCoreAgentApiModelId(`${CORE_AGENT_VENDOR}/anthropic/claude-opus-4.8`), 'anthropic/claude-opus-4.8');
		assert.strictEqual(toCoreAgentApiModelId('openai/gpt-5.6-sol'), 'openai/gpt-5.6-sol');
		assert.strictEqual(toCoreAgentApiModelId(''), CORE_AGENT_DEFAULT_MODEL_ID);
	});
});
