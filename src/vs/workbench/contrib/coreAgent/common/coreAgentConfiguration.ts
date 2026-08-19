/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../nls.js';
import { ConfigurationScope, Extensions, IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { CORE_AGENT_CONFIG_KEY } from '../../../services/chat/common/coreAgentMode.js';

export function registerCoreAgentConfiguration(): void {
	const configurationRegistry = Registry.as<IConfigurationRegistry>(Extensions.Configuration);
	configurationRegistry.registerConfiguration({
		properties: {
			[CORE_AGENT_CONFIG_KEY]: {
				type: 'boolean',
				default: true,
				description: localize('coreAgent.config.enabled', 'Use the in-workbench Core Agent with CUSTOM_LLM_URL instead of the Copilot chat extension.'),
				scope: ConfigurationScope.APPLICATION,
			},
		},
	});
}
