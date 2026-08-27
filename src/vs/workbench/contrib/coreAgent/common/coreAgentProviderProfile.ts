/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../nls.js';
import { CORE_AGENT_DEFAULT_MODEL_ID } from '../../../services/chat/common/coreAgentMode.js';
import { nullExtensionDescription } from '../../../services/extensions/common/extensions.js';
import { ChatAgentLocation } from '../../chat/common/constants.js';
import { ILanguageModelChatMetadataAndIdentifier } from '../../chat/common/languageModels.js';
import { CORE_AGENT_VENDOR } from './coreAgentConstants.js';

export interface ICoreAgentProviderProfile {
	readonly id: string;
	readonly matchModel: (modelId: string) => boolean;
	/** When true, tool requests use non-streaming HTTP first (some providers emit broken streamed tool calls). */
	readonly preferNonStreamingToolCalls?: boolean;
	readonly parallelToolCalls?: boolean;
	readonly maxParallelToolCalls?: number;
	readonly extraRequestFields?: Record<string, unknown>;
	readonly promptTokenBudget?: number;
}

const OPENROUTER_GLM_PROFILE: ICoreAgentProviderProfile = {
	id: 'openrouter-glm',
	matchModel: modelId => /glm-/i.test(modelId),
	// Discovery is serial unless the model may emit multiple read/search calls in one turn.
	parallelToolCalls: true,
	maxParallelToolCalls: 8,
	extraRequestFields: {
		reasoning: { effort: 'high' },
	},
};

const OPENAI_DEFAULT_PROFILE: ICoreAgentProviderProfile = {
	id: 'openai-default',
	matchModel: modelId => /(?:^|\/)gpt-|(?:^|\/)o[134]-|openai\//i.test(modelId),
	parallelToolCalls: true,
	maxParallelToolCalls: 8,
};

const GENERIC_OPENAI_PROFILE: ICoreAgentProviderProfile = {
	id: 'generic-openai',
	matchModel: () => true,
	parallelToolCalls: true,
	maxParallelToolCalls: 8,
};

const CORE_AGENT_PROVIDER_PROFILES: readonly ICoreAgentProviderProfile[] = [
	OPENROUTER_GLM_PROFILE,
	OPENAI_DEFAULT_PROFILE,
	GENERIC_OPENAI_PROFILE,
];

export const CORE_AGENT_DEFAULT_PROVIDER_ORDER: Readonly<Record<string, readonly string[]>> = {
	[CORE_AGENT_DEFAULT_MODEL_ID]: ['deepinfra', 'coreweave'],
};

export interface ICoreAgentSelectableModel {
	readonly id: string;
	readonly name: string;
	readonly isDefault?: boolean;
}

export const CORE_AGENT_SELECTABLE_MODELS: readonly ICoreAgentSelectableModel[] = [
	{ id: 'anthropic/claude-opus-4.8', name: 'Opus 4.8' },
	{ id: 'openai/gpt-5.6-sol', name: 'GPT 5.6 Sol' },
	{ id: CORE_AGENT_DEFAULT_MODEL_ID, name: 'GLM 5.2', isDefault: true },
];

export function toCoreAgentApiModelId(modelId: string): string {
	const prefix = `${CORE_AGENT_VENDOR}/`;
	if (modelId.startsWith(prefix)) {
		return modelId.slice(prefix.length) || CORE_AGENT_DEFAULT_MODEL_ID;
	}
	return modelId || CORE_AGENT_DEFAULT_MODEL_ID;
}

export function createCoreAgentLanguageModelInfos(): ILanguageModelChatMetadataAndIdentifier[] {
	return CORE_AGENT_SELECTABLE_MODELS.map(model => {
		const isDefault = !!model.isDefault;
		return {
			identifier: `${CORE_AGENT_VENDOR}/${model.id}`,
			metadata: {
				extension: nullExtensionDescription.identifier,
				name: coreAgentModelDisplayName(model),
				id: model.id,
				vendor: CORE_AGENT_VENDOR,
				version: '1.0.0',
				family: model.id,
				maxInputTokens: 128_000,
				maxOutputTokens: 16_384,
				isDefaultForLocation: isDefault ? { [ChatAgentLocation.Chat]: true } : {},
				isUserSelectable: true,
				capabilities: {
					vision: false,
					toolCalling: true,
					agentMode: true,
				},
			},
		};
	});
}

function coreAgentModelDisplayName(model: ICoreAgentSelectableModel): string {
	switch (model.id) {
		case 'anthropic/claude-opus-4.8':
			return localize('coreAgent.model.opus48', 'Opus 4.8');
		case 'openai/gpt-5.6-sol':
			return localize('coreAgent.model.gpt56sol', 'GPT 5.6 Sol');
		case CORE_AGENT_DEFAULT_MODEL_ID:
			return localize('coreAgent.model.glm52', 'GLM 5.2');
		default:
			return model.name;
	}
}

export function resolveCoreAgentProviderProfile(modelId: string): ICoreAgentProviderProfile {
	for (const profile of CORE_AGENT_PROVIDER_PROFILES) {
		if (profile.matchModel(modelId)) {
			return profile;
		}
	}
	return GENERIC_OPENAI_PROFILE;
}

export function resolveCoreAgentProviderOrder(modelId: string, setting: unknown): string[] | undefined {
	if (!setting || typeof setting !== 'object' || Array.isArray(setting)) {
		return undefined;
	}
	const value = (setting as Record<string, unknown>)[modelId];
	if (!Array.isArray(value) || value.length === 0) {
		return undefined;
	}
	const order = value.filter((entry): entry is string => typeof entry === 'string' && entry.trim().length > 0).map(entry => entry.trim());
	return order.length > 0 ? order : undefined;
}

export function withCoreAgentProviderOrder(profile: ICoreAgentProviderProfile, order: string[] | undefined): ICoreAgentProviderProfile {
	if (!order?.length) {
		return profile;
	}
	return {
		...profile,
		extraRequestFields: {
			...profile.extraRequestFields,
			provider: { order },
		},
	};
}

export function resolveCoreAgentRequestProfile(modelId: string, setting: unknown): ICoreAgentProviderProfile {
	return withCoreAgentProviderOrder(resolveCoreAgentProviderProfile(modelId), resolveCoreAgentProviderOrder(modelId, setting));
}
