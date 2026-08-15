/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

export const CORE_AGENT_VENDOR = 'core-agent';
export const CORE_AGENT_HELLO_AGENT_ID = 'core-agent.hello';

export const CORE_AGENT_READ_FILE_TOOL_ID = 'coreAgent_readFile';
export const CORE_AGENT_INDEX_FILE_TOOL_ID = 'coreAgent_indexFile';
export const CORE_AGENT_GREP_SEARCH_TOOL_ID = 'coreAgent_grepSearch';
export const CORE_AGENT_LIST_DIR_TOOL_ID = 'coreAgent_listDir';
export const CORE_AGENT_REPLACE_STRING_TOOL_ID = 'coreAgent_replaceString';
export const CORE_AGENT_RUN_SHELL_TOOL_ID = 'coreAgent_runShell';

/** OpenAI function names exposed to the model (must match IToolData.toolReferenceName). */
export const CORE_AGENT_TOOL_OPENAI_NAMES = {
	readFile: 'read_file',
	indexFile: 'index',
	grepSearch: 'grep_search',
	listDir: 'list_dir',
	replaceString: 'replace_string_in_file',
	runShell: 'run_shell',
} as const;

/** Refuse to index files larger than this; the model should read_file with offset/limit instead. */
export const CORE_AGENT_INDEX_FILE_MAX_BYTES = 2 * 1024 * 1024;

/** Maximum shell output (stdout + stderr) returned to the model in one tool call. */
export const CORE_AGENT_SHELL_MAX_OUTPUT_BYTES = 80_000;
/** Default shell command timeout in milliseconds. */
export const CORE_AGENT_SHELL_DEFAULT_TIMEOUT_MS = 120_000;
/** Maximum allowed shell command timeout in milliseconds. */
export const CORE_AGENT_SHELL_MAX_TIMEOUT_MS = 600_000;

export const CORE_AGENT_DEFAULT_MAX_TOOL_ITERATIONS = 200;
export const CORE_AGENT_DEFAULT_MAX_REPEATED_TOOL_FAILURES = 3;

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
