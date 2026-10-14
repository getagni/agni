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

import { CORE_AGENT_SELECTABLE_MODELS, ICoreAgentSelectableModel } from './coreAgentProviderProfiles.js';

export * from './coreAgentProviderProfiles.js';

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
