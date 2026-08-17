/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { relativePath } from '../../../../../../base/common/resources.js';
import { URI } from '../../../../../../base/common/uri.js';
import { env } from '../../../../../../base/common/process.js';
import { IWorkspaceContextService, IWorkspaceFolder } from '../../../../../../platform/workspace/common/workspace.js';
import { ManageTodoListToolToolId } from '../../../../chat/common/tools/builtinTools/manageTodoListTool.js';

export const CORE_AGENT_IDENTITY = 'You are Core Agent, an expert coding assistant integrated into VS Code.';

/** Separates cacheable static instructions from per-session dynamic context. */
export const CORE_AGENT_PROMPT_DYNAMIC_BOUNDARY = '--- session context ---';

export interface ICoreAgentPromptContext {
	readonly workspaceLine: string;
	readonly cwdLine: string | undefined;
	readonly planContext?: string;
	readonly agentsMdSection?: string;
	readonly skillsIndexSection?: string;
	readonly platform?: string;
	readonly shell?: string;
	readonly dateLabel?: string;
}

export function buildCoreAgentPromptContext(
	workspaceService: IWorkspaceContextService,
	workingDirectory: URI | undefined,
	planContext?: string,
): ICoreAgentPromptContext {
	const folders = workspaceService.getWorkspace().folders;
	const cwd = workingDirectory ?? folders[0]?.uri;
	const cwdLabel = cwd ? relativePath(folders[0]?.uri ?? cwd, cwd) ?? cwd.fsPath : undefined;

	const workspaceLine = folders.length
		? `Workspace folders:\n${folders.map((f: IWorkspaceFolder) => `- ${f.name}: ${f.uri.fsPath}`).join('\n')}`
		: 'No workspace folder is open.';

	const cwdLine = cwdLabel ? `Current working directory: ${cwdLabel}` : undefined;

	return {
		workspaceLine,
		cwdLine,
		planContext,
		platform: env.platform,
		shell: env['SHELL'] || env['ComSpec'],
		dateLabel: new Date().toDateString(),
	};
}

export function assemblePrompt(staticParts: string[], dynamicParts: string[]): string {
	const staticBlock = staticParts.filter(Boolean).join('\n\n');
	const dynamicBlock = dynamicParts.filter(Boolean).join('\n\n');
	if (!dynamicBlock) {
		return staticBlock;
	}
	return [staticBlock, CORE_AGENT_PROMPT_DYNAMIC_BOUNDARY, dynamicBlock].join('\n\n');
}

export function buildEnvironmentSection(context: ICoreAgentPromptContext): string {
	const lines = ['# Environment'];
	if (context.platform) {
		lines.push(`Platform: ${context.platform}`);
	}
	if (context.shell) {
		lines.push(`Shell: ${context.shell}`);
	}
	if (context.dateLabel) {
		lines.push(`Date: ${context.dateLabel}`);
	}
	return lines.join('\n');
}

export const CORE_AGENT_TOOL_CALLING_INSTRUCTIONS = [
	'When calling tools, always provide all required parameters as JSON.',
	'For grep_search, always include "query" with the exact term to find.',
	'For read_file, always include "filePath". For list_dir, always include "path".',
	`For ${ManageTodoListToolToolId}, always include "todoList" with the complete list of items (id, title, status).`,
	'Never call a tool with empty parameters {}.',
].join('\n');

const AGENT_MODE_BEHAVIOR = [
	'Adapt to the user request:',
	'- Questions and exploration: answer using read/search tools; do not edit files or run terminal commands unless the user asks for changes.',
	'- Focused edits: read the target file first, make minimal precise edits, prefer replace_string_in_file over broad rewrites.',
	'- Full tasks: search before editing, verify changes (run tests/commands when appropriate), iterate until done.',
].join('\n');

export { AGENT_MODE_BEHAVIOR };
