/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { URI } from '../../../../../base/common/uri.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { ChatModeKind } from '../../../chat/common/constants.js';
import { IChatService } from '../../../chat/common/chatService/chatService.js';
import { IChatAgentHistoryEntry, IChatAgentRequest } from '../../../chat/common/participants/chatAgents.js';
import { CoreAgentHarnessMode } from './coreAgentHarnessTypes.js';
import { buildCoreAgentAgentModePrompt } from './prompts/coreAgentAgentModePrompt.js';
import { buildCoreAgentPlanModePrompt } from './prompts/coreAgentPlanModePrompt.js';
import { buildCoreAgentPromptContext } from './prompts/coreAgentPromptShared.js';

export function resolveCoreAgentHarnessMode(request: IChatAgentRequest, chatService: IChatService): CoreAgentHarnessMode {
	const session = chatService.getSession(request.sessionResource);
	const reqModel = session?.getRequests().find(r => r.id === request.requestId);
	const modeKind = reqModel?.modeInfo?.kind;
	const modeName = reqModel?.modeInfo?.modeInstructions?.name ?? request.modeInstructions?.name;

	if (modeName && /^plan$/i.test(modeName)) {
		return CoreAgentHarnessMode.Plan;
	}

	switch (modeKind) {
		case ChatModeKind.Ask:
		case ChatModeKind.Edit:
		case ChatModeKind.Agent:
		default:
			return CoreAgentHarnessMode.Agent;
	}
}

export function buildCoreAgentSystemPrompt(
	mode: CoreAgentHarnessMode,
	workspaceService: IWorkspaceContextService,
	workingDirectory: URI | undefined,
	planContext?: string,
	agentsMdSection?: string,
	skillsIndexSection?: string,
	requestContextSection?: string,
): string {
	const context = { ...buildCoreAgentPromptContext(workspaceService, workingDirectory, planContext), agentsMdSection, skillsIndexSection, requestContextSection };

	switch (mode) {
		case CoreAgentHarnessMode.Plan:
			return buildCoreAgentPlanModePrompt(context);
		case CoreAgentHarnessMode.Agent:
		default:
			return buildCoreAgentAgentModePrompt(context);
	}
}

export function extractPlanContextFromHistory(history: IChatAgentHistoryEntry[]): string | undefined {
	for (let i = history.length - 1; i >= 0; i--) {
		const entry = history[i]!;
		for (const part of entry.response) {
			if (part.kind === 'markdownContent') {
				const value = typeof part.content === 'string' ? part.content : part.content?.value;
				if (value && value.length > 200 && /(^|\n)#+\s/m.test(value)) {
					return value;
				}
			}
		}
	}
	return undefined;
}

export function isBuildFromPlanRequest(message: string): boolean {
	const trimmed = message.trim().toLowerCase();
	return trimmed === 'build' || trimmed === 'build plan' || trimmed.startsWith('implement the plan');
}
