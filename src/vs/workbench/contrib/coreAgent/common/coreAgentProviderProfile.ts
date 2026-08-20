/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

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
		provider: { order: ['deepinfra', 'coreweave'] },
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

export function resolveCoreAgentProviderProfile(modelId: string): ICoreAgentProviderProfile {
	for (const profile of CORE_AGENT_PROVIDER_PROFILES) {
		if (profile.matchModel(modelId)) {
			return profile;
		}
	}
	return GENERIC_OPENAI_PROFILE;
}
