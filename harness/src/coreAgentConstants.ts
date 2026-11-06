/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Agni. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0. See LICENSE.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

export const CORE_AGENT_VENDOR = 'core-agent';
export const CORE_AGENT_HELLO_AGENT_ID = 'core-agent.hello';

export const CORE_AGENT_READ_FILE_TOOL_ID = 'coreAgent_readFile';
export const CORE_AGENT_GREP_SEARCH_TOOL_ID = 'coreAgent_grepSearch';
export const CORE_AGENT_WEB_SEARCH_TOOL_ID = 'coreAgent_webSearch';
export const CORE_AGENT_WEB_FETCH_TOOL_ID = 'coreAgent_webFetch';
export const CORE_AGENT_LIST_DIR_TOOL_ID = 'coreAgent_listDir';
export const CORE_AGENT_REPLACE_STRING_TOOL_ID = 'coreAgent_replaceString';
export const CORE_AGENT_RUN_SHELL_TOOL_ID = 'coreAgent_runShell';
export const CORE_AGENT_APPLY_PATCH_TOOL_ID = 'coreAgent_applyPatch';
export const CORE_AGENT_RUN_SUBAGENT_TOOL_ID = 'coreAgent_runSubagent';
export const CORE_AGENT_SHELL_JOB_TOOL_ID = 'coreAgent_runShellJob';

/** OpenAI function names exposed to the model (must match ToolDefinition.toolReferenceName). */
export const CORE_AGENT_TOOL_OPENAI_NAMES = {
	readFile: 'read_file',
	grepSearch: 'grep_search',
	webSearch: 'web_search',
	webFetch: 'web_fetch',
	listDir: 'list_dir',
	replaceString: 'replace_string_in_file',
	runShell: 'run_shell',
	applyPatch: 'apply_patch',
	runSubagent: 'run_subagent',
	runShellJob: 'run_shell_job',
	taskComplete: 'task_complete',
	askQuestions: 'askQuestions',
	reviewPlan: 'reviewPlan',
} as const;

/** Refuse to build a skeleton for files larger than this; read_file falls back to a truncated window. */
export const CORE_AGENT_INDEX_FILE_MAX_BYTES = 2 * 1024 * 1024;

/** Maximum shell output (stdout + stderr) returned to the model in one tool call. */
export const CORE_AGENT_SHELL_MAX_OUTPUT_BYTES = 80_000;
/** Default shell command timeout in milliseconds. */
export const CORE_AGENT_SHELL_DEFAULT_TIMEOUT_MS = 120_000;
/** Maximum allowed shell command timeout in milliseconds. */
export const CORE_AGENT_SHELL_MAX_TIMEOUT_MS = 600_000;

export const CORE_AGENT_DEFAULT_MAX_TOOL_ITERATIONS = 80;
export const CORE_AGENT_HARD_ITERATION_CAP = 80;
export const CORE_AGENT_DEFAULT_SOFT_PROGRESS_BUDGET = 24;
export const CORE_AGENT_TURN_WINDOW = 500;
export const CORE_AGENT_DEFAULT_MAX_REPEATED_TOOL_FAILURES = 3;
export const CORE_AGENT_DEFAULT_MAX_PARALLEL_TOOLS = 8;
export const CORE_AGENT_DEFAULT_INPUT_WINDOW_TOKENS = 200_000;
/** Compact long transcripts well before they approach the provider's full context limit. */
export const CORE_AGENT_COMPACTION_TARGET_TOKENS = 32_000;
export const CORE_AGENT_STALL_NO_PROGRESS_LIMIT = 3;
export const CORE_AGENT_STALL_THRASH_LIMIT = 12;
export const CORE_AGENT_READ_FILE_SMALL_MAX_LINES = 250;
export const CORE_AGENT_READ_FILE_SMALL_MAX_BYTES = 32 * 1024;
export const CORE_AGENT_MAX_SUBAGENT_TURNS = 16;
export const CORE_AGENT_MAX_SUBAGENT_FANOUT = 2;
export const CORE_AGENT_MAX_SUBAGENT_DEPTH = 1;

export const CORE_AGENT_MISSION_CONTROLLER_CONFIG_KEY = 'chat.coreAgent.missionController';
export const CORE_AGENT_PARALLEL_SCHEDULER_CONFIG_KEY = 'chat.coreAgent.parallelScheduler';
export const CORE_AGENT_COMPACTION_CONFIG_KEY = 'chat.coreAgent.compaction';
export const CORE_AGENT_SUBAGENTS_CONFIG_KEY = 'chat.coreAgent.subagents';
export const CORE_AGENT_PROVIDER_ORDER_CONFIG_KEY = 'chat.coreAgent.providerOrder';

/** Maximum grep match lines returned to the model in one tool call. */
export const CORE_AGENT_GREP_MAX_MATCH_LINES = 100;
/** Maximum characters of grep output returned to the model. */
export const CORE_AGENT_GREP_MAX_OUTPUT_CHARS = 24_000;
/** Maximum preview text length per grep match line. */
export const CORE_AGENT_GREP_MAX_PREVIEW_CHARS = 500;

/** Maximum directory entries returned by list_dir. */
export const CORE_AGENT_LIST_DIR_MAX_ENTRIES = 500;
/** Maximum characters of list_dir output returned to the model. */
export const CORE_AGENT_LIST_DIR_MAX_OUTPUT_CHARS = 24_000;

/** Depth-1 instruction files loaded from pointers in root AGENTS.md. */
export const CORE_AGENT_AGENTS_MD_MAX_INCLUDES = 8;
export const CORE_AGENT_AGENTS_MD_INCLUDE_MAX_BYTES = 32 * 1024;
export const CORE_AGENT_AGENTS_MD_INCLUDES_MAX_TOTAL_BYTES = 48 * 1024;
