/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { hasCustomLlmCredentials } from './coreAgentEnvironment.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { RawContextKey } from '../../../../platform/contextkey/common/contextkey.js';

export const CORE_AGENT_CONFIG_KEY = 'chat.coreAgent.enabled';

export const CoreAgentContextKeys = {
	enabled: new RawContextKey<boolean>('chat.coreAgent.enabled', false, true),
};

export * from './coreAgentEnvironment.js';

/** True when the in-workbench Core Agent product path is enabled (independent of CUSTOM_LLM_*). */
export function isCoreAgentProductEnabled(configurationService: IConfigurationService): boolean {
	return configurationService.getValue<boolean>(CORE_AGENT_CONFIG_KEY) !== false;
}

/** True when Core Agent is enabled and CUSTOM_LLM_URL + CUSTOM_LLM_TOKEN are set. */
export function isCoreAgentModeEnabled(configurationService: IConfigurationService): boolean {
	return isCoreAgentProductEnabled(configurationService) && hasCustomLlmCredentials();
}
