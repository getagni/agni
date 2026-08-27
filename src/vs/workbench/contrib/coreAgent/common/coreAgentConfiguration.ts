/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CORE_AGENT_COMPACTION_CONFIG_KEY, CORE_AGENT_MISSION_CONTROLLER_CONFIG_KEY, CORE_AGENT_PARALLEL_SCHEDULER_CONFIG_KEY, CORE_AGENT_PROVIDER_ORDER_CONFIG_KEY, CORE_AGENT_SUBAGENTS_CONFIG_KEY } from './coreAgentConstants.js';
import { localize } from '../../../../nls.js';
import { ConfigurationScope, Extensions, IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { CORE_AGENT_CONFIG_KEY } from '../../../services/chat/common/coreAgentMode.js';
import { CORE_AGENT_DEFAULT_PROVIDER_ORDER } from './coreAgentProviderProfile.js';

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
			[CORE_AGENT_MISSION_CONTROLLER_CONFIG_KEY]: {
				type: 'boolean',
				default: true,
				description: localize('coreAgent.config.missionController', 'Enable the Core Agent mission controller (evidence, verified completion, and terminal states).'),
				tags: ['experimental'],
			},
			[CORE_AGENT_PARALLEL_SCHEDULER_CONFIG_KEY]: {
				type: 'boolean',
				default: true,
				description: localize('coreAgent.config.parallelScheduler', 'Enable bounded parallel execution of independent Core Agent read/search tools.'),
				tags: ['experimental'],
			},
			[CORE_AGENT_COMPACTION_CONFIG_KEY]: {
				type: 'boolean',
				default: true,
				description: localize('coreAgent.config.compaction', 'Compact outbound Core Agent model context near the input-window threshold.'),
				tags: ['experimental'],
			},
			[CORE_AGENT_SUBAGENTS_CONFIG_KEY]: {
				type: 'boolean',
				default: false,
				description: localize('coreAgent.config.subagents', 'Allow Core Agent to offer run_subagent. Off until a nested harness exists.'),
				tags: ['experimental'],
			},
			[CORE_AGENT_PROVIDER_ORDER_CONFIG_KEY]: {
				type: 'object',
				additionalProperties: {
					type: 'array',
					items: { type: 'string' },
				},
				default: { ...CORE_AGENT_DEFAULT_PROVIDER_ORDER },
				description: localize('coreAgent.config.providerOrder', 'Per-model OpenRouter provider order for Core Agent. Keys are model slugs; values are ordered provider ids. An empty or missing list omits the provider field.'),
				included: false,
				scope: ConfigurationScope.APPLICATION,
			},
		},
	});
}
