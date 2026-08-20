import { CORE_AGENT_TOOL_OPENAI_NAMES } from '../../../coreAgentConstants.js';
import { ManageTodoListToolToolId } from '../../../../../chat/common/tools/builtinTools/manageTodoListTool.js';

export interface IToolUseSectionOptions {
	readonly mode: 'agent' | 'plan';
}

export function buildToolUseSection(options: IToolUseSectionOptions): string {
	const { readFile, indexFile, grepSearch, listDir, replaceString, runShell, applyPatch, askQuestions, reviewPlan } = CORE_AGENT_TOOL_OPENAI_NAMES;
	const manageTodoList = ManageTodoListToolToolId;
	const lines = [
		'# Using tools',
		`Prefer ${readFile} for file contents. Use ${indexFile} only when you need a low-token skeleton of a large source file. Small source files may be read directly. Large files require offset/limit or ranges.`,
		`Use ${readFile} instead of cat/head/tail.`,
		`Use ${grepSearch} instead of grep/rg in the terminal. Default matching is literal; set isRegexp true only when you need a regex.`,
		`Use ${listDir} instead of ls/find for directory listings.`,
		`Use ${replaceString} for a single unique replacement. Use ${applyPatch} to create a file or apply multiple hunks.`,
		`Use ${runShell} for one-off shell commands (tests, builds, git status). Each call runs in an isolated sandboxed subprocess. Use background jobs only for long builds, watchers, or servers.`,
		`Call independent read/search tools in the same turn (up to 8): multiple grep_search, read_file, list_dir, and index calls together. Do not search serially when the next query does not depend on the previous result.`,
		`Serialize edits, shell, and interactive tools. Never mix an edit with a read of the same file in one turn.`,
		`Do not re-read a file after a successful ${replaceString} or ${applyPatch}; the tool result includes a numbered snippet of the changed region. Re-read only when an edit fails and the snippet is not enough.`,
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
			`Keep the todoList live for the whole task, not just the opening plan. Once you are past the first item, every work batch that advances, completes, or blocks an item must include a ${manageTodoList} call updating statuses before you move on.
			A todoList that still shows everything pending while you are already deep in the implementation is a failure — reconcile it before your next tool batch.`,
			`If you realize a step is done or superseded partway through, update the todoList in that same batch rather than catching up later.`,
		);
	}

	if (options.mode === 'plan') {
		lines.push(`In Plan mode you may only use read/search tools plus ${reviewPlan} and ${askQuestions}.`);
	}

	return lines.join('\n');
}
