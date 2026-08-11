/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CORE_AGENT_TOOL_OPENAI_NAMES } from '../../../coreAgentConstants.js';

export interface IToolUseSectionOptions {
	readonly mode: 'agent' | 'plan';
}

export function buildToolUseSection(options: IToolUseSectionOptions): string {
	const { readFile, grepSearch, listDir, replaceString, runShell } = CORE_AGENT_TOOL_OPENAI_NAMES;
	const lines = [
		'# Using tools',
		`Use ${readFile} instead of cat/head/tail.`,
		`Use ${grepSearch} instead of grep/rg in the terminal.`,
		`Use ${listDir} instead of ls/find for directory listings.`,
		`Use ${replaceString} for edits instead of sed/awk.`,
		`Use ${runShell} for one-off shell commands (tests, builds, git status). Each call runs in an isolated sandboxed subprocess.`,
		'Call independent tools in parallel; call dependent tools sequentially.',
		'Never call a tool with empty parameters {}.',
		'Never say tool names to the user — describe actions in plain language.',
	];

	if (options.mode === 'plan') {
		lines.push('In Plan mode you may only use read/search tools plus review_plan and ask_questions.');
	}

	return lines.join('\n');
}
