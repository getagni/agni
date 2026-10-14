/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { CORE_AGENT_DEFAULT_MODEL_ID, isCustomLlmDebugEnabled, stripOpenRouterRoutingSuffix } from '../../../../services/chat/common/coreAgentMode.js';
import { nullExtensionDescription } from '../../../../services/extensions/common/extensions.js';
import { IChatService } from '../../../chat/common/chatService/chatService.js';
import { ILanguageModelsService } from '../../../chat/common/languageModels.js';
import { ILanguageModelToolsService } from '../../../chat/common/tools/languageModelToolsService.js';
import { CORE_AGENT_VENDOR } from '../coreAgentConstants.js';
import { resolveCoreAgentProviderProfile } from '../coreAgentProviderProfile.js';
import { createCoreAgentAgento11ySession } from './coreAgentAgento11y.js';
import { CoreAgentHarnessRuntime, ICoreAgentHarnessHost } from './coreAgentHarnessRuntime.js';
import { CoreAgentHarnessMode } from './coreAgentHarnessTypes.js';
import {
	buildCoreAgentSystemPrompt,
	extractPlanContextFromHistory,
	isBuildFromPlanRequest,
	resolveCoreAgentHarnessMode,
} from './coreAgentPromptBuilder.js';
import { formatCoreAgentRequestContextSection, serializeCoreAgentRequestContext } from './coreAgentRequestContext.js';
import {
	buildCoreAgentHistoryMessages,
	resolveCoreAgentTools
} from './coreAgentToolSelector.js';
import { CoreAgentWorkspaceDiscoveryCache } from './coreAgentWorkspaceDiscoveryCache.js';
import { matchingWorkspaceSkills } from './coreAgentWorkspaceSkills.js';

export type { ICoreAgentHarnessResult } from './coreAgentHarnessRuntime.js';

export class CoreAgentHarness extends CoreAgentHarnessRuntime {
	constructor(
		@ILanguageModelsService _languageModelsService: ILanguageModelsService,
		@ILanguageModelToolsService _languageModelToolsService: ILanguageModelToolsService,
		@IChatService _chatService: IChatService,
		@IWorkspaceContextService _workspaceContextService: IWorkspaceContextService,
		@IFileService _fileService: IFileService,
		@ILogService _logService: ILogService,
		@IConfigurationService _configurationService: IConfigurationService,
	) {
		const discoveryCache = new CoreAgentWorkspaceDiscoveryCache();
		const host: ICoreAgentHarnessHost = {
			log: _logService,
			debug: isCustomLlmDebugEnabled,
			getFlag: key => _configurationService?.getValue<boolean>(key),
			sendChatRequest: (model, messages, options, token) => _languageModelsService.sendChatRequest(model, nullExtensionDescription.identifier, messages, options, token),
			invokeTool: (invocation, countTokens, token) => _languageModelToolsService.invokeTool(invocation, countTokens, token),
			countTokens: (model, message, token) => _languageModelsService.computeTokenLength(model, message, token),
			createObservabilitySession: createCoreAgentAgento11ySession,
			prepare: async (request, history, token) => {
				const userText = request.message.trim();
				let mode = resolveCoreAgentHarnessMode(request, _chatService);
				let planContext: string | undefined;
				if (isBuildFromPlanRequest(userText)) {
					planContext = extractPlanContextFromHistory(history);
					if (planContext) {
						mode = CoreAgentHarnessMode.Agent;
					}
				}

				const modelId = resolveLanguageModelIdentifier(request.userSelectedModelId, _languageModelsService);
				const profile = resolveCoreAgentProviderProfile(modelId);
				const folders = _workspaceContextService.getWorkspace().folders;
				const { agentsMdSection, skillsIndexSection, skills } = await discoveryCache.loadSections(_fileService, folders, _logService, token);
				const requestContext = serializeCoreAgentRequestContext(request, mode);
				const requestContextSection = formatCoreAgentRequestContextSection(requestContext);
				const systemPrompt = buildCoreAgentSystemPrompt(
					mode,
					_workspaceContextService,
					request.workingDirectory,
					planContext,
					agentsMdSection,
					skillsIndexSection,
					requestContextSection,
				);
				return { mode, modelId, profile, systemPrompt, planContext, matchingSkillPaths: matchingWorkspaceSkills(userText, skills).map(skill => skill.filePath), tools: resolveCoreAgentTools(mode, _languageModelToolsService.getTools(_languageModelsService.lookupLanguageModel(modelId))), messages: buildCoreAgentHistoryMessages(history) };
			},
		};
		super(host);
	}

}

function resolveLanguageModelIdentifier(userSelectedModelId: string | undefined, languageModelsService: ILanguageModelsService): string {
	const defaultIdentifier = `${CORE_AGENT_VENDOR}/${CORE_AGENT_DEFAULT_MODEL_ID}`;
	if (!userSelectedModelId) {
		return defaultIdentifier;
	}
	if (languageModelsService.lookupLanguageModel(userSelectedModelId)) {
		return userSelectedModelId;
	}
	const withoutRoutingSuffix = stripOpenRouterRoutingSuffix(userSelectedModelId);
	if (withoutRoutingSuffix !== userSelectedModelId && languageModelsService.lookupLanguageModel(withoutRoutingSuffix)) {
		return withoutRoutingSuffix;
	}
	if (languageModelsService.lookupLanguageModel(defaultIdentifier)) {
		return defaultIdentifier;
	}
	return userSelectedModelId;
}
