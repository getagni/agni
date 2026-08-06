/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { relativePath } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { IWorkspaceContextService, IWorkspaceFolder } from '../../../../../platform/workspace/common/workspace.js';
import { ChatModeKind } from '../../../chat/common/constants.js';
import { IChatService } from '../../../chat/common/chatService/chatService.js';
import { IChatAgentHistoryEntry, IChatAgentRequest } from '../../../chat/common/participants/chatAgents.js';
import { CoreAgentHarnessMode } from './coreAgentHarnessTypes.js';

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
			return CoreAgentHarnessMode.Ask;
		case ChatModeKind.Edit:
			return CoreAgentHarnessMode.Edit;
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
): string {
	const folders = workspaceService.getWorkspace().folders;
	const cwd = workingDirectory ?? folders[0]?.uri;
	const cwdLabel = cwd ? relativePath(folders[0]?.uri ?? cwd, cwd) ?? cwd.fsPath : undefined;

	const workspaceLine = folders.length
		? `Workspace folders:\n${folders.map((f: IWorkspaceFolder) => `- ${f.name}: ${f.uri.fsPath}`).join('\n')}`
		: 'No workspace folder is open.';

	const cwdLine = cwdLabel ? `Current working directory: ${cwdLabel}` : '';

	const modeInstructions: Record<CoreAgentHarnessMode, string> = {
		[CoreAgentHarnessMode.Ask]: 'You are in Ask mode. Answer questions and explore the codebase using read-only tools. Do not edit files or run terminal commands.',
		[CoreAgentHarnessMode.Agent]: 'You are in Agent mode. Complete coding tasks autonomously using the available tools. Search before editing, verify changes, and iterate until done.',
		[CoreAgentHarnessMode.Edit]: 'You are in Edit mode. Focus on making precise file edits. Prefer read/search tools first, then apply minimal edits.',
		[CoreAgentHarnessMode.Plan]: 'You are in Plan mode. Research the codebase and produce a detailed markdown implementation plan. Do not edit files or run terminal commands. When the plan is ready, present it clearly for user review.',
	};

	const parts = [
		'You are Core Agent, an expert coding assistant integrated into VS Code.',
		modeInstructions[mode],
		buildToolCallingInstructions(mode),
		workspaceLine,
		cwdLine,
	].filter(Boolean);

	if (planContext) {
		parts.push('Approved implementation plan:\n' + planContext);
	}

	return parts.join('\n\n');
}

function buildToolCallingInstructions(mode: CoreAgentHarnessMode): string | undefined {
	switch (mode) {
		case CoreAgentHarnessMode.Agent:
		case CoreAgentHarnessMode.Edit:
			return [
				'When calling tools, always provide all required parameters as JSON.',
				'For grep_search, always include "query" with the exact term to find.',
				'For read_file, always include "filePath". For list_dir, always include "path".',
				'Never call a tool with empty parameters {}.',
			].join('\n');
		default:
			return undefined;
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
