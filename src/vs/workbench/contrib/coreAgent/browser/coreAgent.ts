/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { IRequestService } from '../../../../platform/request/common/request.js';
import { ChatAgentLocation, ChatModeKind } from '../../chat/common/constants.js';
import { IChatAgentHistoryEntry, IChatAgentImplementation, IChatAgentRequest, IChatAgentResult } from '../../chat/common/participants/chatAgents.js';
import { IChatProgress } from '../../chat/common/chatService/chatService.js';
import { nullExtensionDescription } from '../../../services/extensions/common/extensions.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { readCustomLlmEnv } from '../../../services/chat/common/coreAgentMode.js';
import { generateCoreAgentChatTitle, requestCoreAgentChatTitle } from '../common/coreAgentChatTitle.js';
import { CoreAgentHarness } from '../common/harness/coreAgentHarness.js';
import { CORE_AGENT_HELLO_AGENT_ID } from '../common/coreAgentConstants.js';

export class CoreAgent extends Disposable implements IChatAgentImplementation {

	private readonly _harness: CoreAgentHarness;

	constructor(
		@IInstantiationService instantiationService: IInstantiationService,
		@IRequestService private readonly _requestService: IRequestService,
		@ILogService private readonly _logService: ILogService,
	) {
		super();
		this._harness = instantiationService.createInstance(CoreAgentHarness);
	}

	async invoke(request: IChatAgentRequest, progress: (parts: IChatProgress[]) => void, history: IChatAgentHistoryEntry[], token: CancellationToken): Promise<IChatAgentResult> {
		return this._harness.run(request, progress, history, token);
	}

	async provideChatTitle(history: IChatAgentHistoryEntry[], token: CancellationToken): Promise<string | undefined> {
		const { url, token: apiToken } = readCustomLlmEnv();
		if (!url || !apiToken) {
			return undefined;
		}
		try {
			return await generateCoreAgentChatTitle(history, (messages, completeToken) => requestCoreAgentChatTitle(
				this._requestService,
				{ url, token: apiToken },
				messages,
				completeToken,
			), token);
		} catch (err) {
			this._logService.warn('[CoreAgent] Chat title generation failed', err);
			return undefined;
		}
	}
}

export function createCoreHelloAgentData(): import('../../chat/common/participants/chatAgents.js').IChatAgentData {
	return {
		id: CORE_AGENT_HELLO_AGENT_ID,
		name: 'coreAgent',
		fullName: localize('coreAgent.agentFullName', 'Core Agent'),
		description: localize('coreAgent.agentDescription', 'Local core agent (CUSTOM_LLM_URL)'),
		isDefault: true,
		isCore: true,
		modes: [ChatModeKind.Agent],
		slashCommands: [],
		disambiguation: [],
		locations: [ChatAgentLocation.Chat],
		metadata: {
			visibleModeIds: [ChatModeKind.Agent, 'plan'],
		},
		extensionId: nullExtensionDescription.identifier,
		extensionVersion: undefined,
		extensionDisplayName: nullExtensionDescription.name,
		extensionPublisherId: nullExtensionDescription.publisher,
	};
}

/** @deprecated Use {@link CoreAgent} */
export { CoreAgent as CoreHelloAgent };
