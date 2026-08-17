import { CORE_AGENT_TOOL_OPENAI_NAMES } from '../../../coreAgentConstants.js';
import { ManageTodoListToolToolId } from '../../../../../chat/common/tools/builtinTools/manageTodoListTool.js';

export interface IToolUseSectionOptions {
	readonly mode: 'agent' | 'plan';
}

export function buildToolUseSection(options: IToolUseSectionOptions): string {
	const { readFile, indexFile, grepSearch, listDir, replaceString, runShell } = CORE_AGENT_TOOL_OPENAI_NAMES;
	const manageTodoList = ManageTodoListToolToolId;
	const lines = [
		'# Using tools',
		`ALWAYS call ${indexFile} on a source file before ${readFile}. Do not call them in the same batch: ${indexFile} first, then ${readFile} with offset and limit from the skeleton. ${readFile} on source files without offset and limit is rejected.`,
		`Use ${readFile} instead of cat/head/tail.`,
		`Use ${grepSearch} instead of grep/rg in the terminal.`,
		`Use ${listDir} instead of ls/find for directory listings.`,
		`Use ${replaceString} for edits instead of sed/awk.`,
		`Use ${runShell} for one-off shell commands (tests, builds, git status). Each call runs in an isolated sandboxed subprocess.`,
		`Call independent tools in parallel; call dependent tools sequentially (${indexFile} then ${readFile} are dependent).`,
		'Never call a tool with empty parameters {}.',
		'Never say tool names to the user — describe actions in plain language.',
	];

	if (options.mode === 'agent') {
		lines.push(
			`Use ${manageTodoList} to break multi-step work into trackable steps rendered live in the UI.`,
			`Use ${manageTodoList} when the task has three or more distinct steps, the request is ambiguous, or the user provides multiple tasks.`,
			`Skip ${manageTodoList} for single-step edits, purely informational requests, or supporting operations (search, read) that are not deliverables.`,
			`When using ${manageTodoList}: include the complete todoList on every call; mark one item in-progress at a time; mark each item completed immediately after finishing it.`,
			`Pair ${manageTodoList} updates with real work in the same tool batch — never call ${manageTodoList} as a standalone round-trip.`,
		);
	}

	if (options.mode === 'plan') {
		lines.push('In Plan mode you may only use read/search tools plus review_plan and ask_questions.');
	}

	return lines.join('\n');
}
