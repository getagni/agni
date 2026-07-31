/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { isCoreAgentProductEnabled } from '../../../services/chat/common/coreAgentMode.js';
import { IChatAgentService } from '../../chat/common/participants/chatAgents.js';
import { CORE_AGENT_HELLO_AGENT_ID } from './coreAgentConstants.js';

/** True when Copilot setup placeholder agents should stay unregistered. */
export function shouldUseCoreAgentInsteadOfCopilotSetup(
	configurationService: IConfigurationService,
	chatAgentService: IChatAgentService,
): boolean {
	if (!isCoreAgentProductEnabled(configurationService)) {
		return false;
	}
	return chatAgentService.getActivatedAgents().some(a => a.id === CORE_AGENT_HELLO_AGENT_ID);
}
