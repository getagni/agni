/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { MarkdownString } from '../../../../base/common/htmlContent.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { nullExtensionDescription } from '../../../services/extensions/common/extensions.js';
import { ChatMessageRole, ILanguageModelsService } from '../../chat/common/languageModels.js';
import { IChatProgress } from '../../chat/common/chatService/chatService.js';
import { ChatAgentLocation, ChatModeKind } from '../../chat/common/constants.js';
import { IChatAgentImplementation, IChatAgentRequest, IChatAgentResult } from '../../chat/common/participants/chatAgents.js';
import { CORE_AGENT_DEFAULT_MODEL_ID } from '../../../services/chat/common/coreAgentMode.js';
import { coalesceStreamingTextChunk } from '../electron-browser/openAiChatCompletions.js';
import { CORE_AGENT_HELLO_AGENT_ID, CORE_AGENT_VENDOR } from '../common/coreAgentConstants.js';

export class CoreHelloAgent extends Disposable implements IChatAgentImplementation {

	constructor(
		@ILanguageModelsService private readonly _languageModelsService: ILanguageModelsService,
		@ILogService private readonly _logService: ILogService,
	) {
		super();
	}

	async invoke(request: IChatAgentRequest, progress: (parts: IChatProgress[]) => void, _history: unknown, token: CancellationToken): Promise<IChatAgentResult> {
		const userText = request.message?.trim() ?? '';
		if (!userText) {
			progress([{ kind: 'markdownContent', content: new MarkdownString(localize('coreAgent.emptyPrompt', 'Please enter a message.')) }]);
			return {};
		}

		const modelId = request.userSelectedModelId ?? `${CORE_AGENT_VENDOR}/${CORE_AGENT_DEFAULT_MODEL_ID}`;

		try {
			const response = await this._languageModelsService.sendChatRequest(
				modelId,
				nullExtensionDescription.identifier,
				[{ role: ChatMessageRole.User, content: [{ type: 'text', value: userText }] }],
				{},
				token,
			);

			let accumulated = '';
			for await (const part of response.stream) {
				if (token.isCancellationRequested) {
					break;
				}
				const chunks = Array.isArray(part) ? part : [part];
				for (const chunk of chunks) {
					if (chunk.type === 'text' && chunk.value) {
						const { accumulated: next, delta } = coalesceStreamingTextChunk(accumulated, chunk.value);
						accumulated = next;
						if (delta) {
							// Chat merges consecutive markdownContent by appending — send deltas only.
							progress([{ kind: 'markdownContent', content: new MarkdownString(delta) }]);
						}
					}
				}
			}
			await response.result;

			if (!accumulated) {
				progress([{ kind: 'markdownContent', content: new MarkdownString(localize('coreAgent.emptyResponse', 'The model returned an empty response.')) }]);
			}
		} catch (err) {
			this._logService.error('[CoreAgent] invoke failed', err);
			const message = err instanceof Error ? err.message : String(err);
			progress([{ kind: 'markdownContent', content: new MarkdownString(localize('coreAgent.error', 'Core Agent error: {0}', message)) }]);
			return { errorDetails: { message } };
		}

		return {};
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
		modes: [ChatModeKind.Ask, ChatModeKind.Edit, ChatModeKind.Agent],
		slashCommands: [],
		disambiguation: [],
		locations: [ChatAgentLocation.Chat],
		metadata: {},
		extensionId: nullExtensionDescription.identifier,
		extensionVersion: undefined,
		extensionDisplayName: nullExtensionDescription.name,
		extensionPublisherId: nullExtensionDescription.publisher,
	};
}
