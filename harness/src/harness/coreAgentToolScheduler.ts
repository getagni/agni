/* Copyright (c) 2026 Agni. Licensed under the GNU Affero General Public License v3.0. */
import { CancellationToken, AskQuestionsToolId, ManageTodoListToolToolId, ReviewPlanToolId, RunSubagentToolId, TaskCompleteToolId } from '../contracts.js';
import { CORE_AGENT_APPLY_PATCH_TOOL_ID, CORE_AGENT_DEFAULT_MAX_PARALLEL_TOOLS, CORE_AGENT_GREP_SEARCH_TOOL_ID, CORE_AGENT_WEB_SEARCH_TOOL_ID, CORE_AGENT_WEB_FETCH_TOOL_ID, CORE_AGENT_LIST_DIR_TOOL_ID, CORE_AGENT_READ_FILE_TOOL_ID, CORE_AGENT_REPLACE_STRING_TOOL_ID, CORE_AGENT_RUN_SHELL_TOOL_ID, CORE_AGENT_RUN_SUBAGENT_TOOL_ID, CORE_AGENT_SHELL_JOB_TOOL_ID, CORE_AGENT_TOOL_OPENAI_NAMES } from '../coreAgentConstants.js';

export enum CoreAgentToolKind {
	ReadOnly = 'read_only',
	StateUi = 'state_ui',
	Mutating = 'mutating',
	Interactive = 'interactive',
	LongRunning = 'long_running',
}

export interface ICoreAgentScheduledToolCall {
	readonly name: string;
	readonly toolId?: string;
	readonly toolCallId: string;
	readonly parameters: Record<string, unknown>;
}

export interface ICoreAgentScheduledToolResult<T> {
	readonly call: ICoreAgentScheduledToolCall;
	readonly value?: T;
	readonly error?: unknown;
	readonly durationMs: number;
}

export function classifyCoreAgentTool(nameOrId: string): CoreAgentToolKind {
	switch (nameOrId) {
		case CORE_AGENT_READ_FILE_TOOL_ID:
		case CORE_AGENT_GREP_SEARCH_TOOL_ID:
		case CORE_AGENT_WEB_SEARCH_TOOL_ID:
		case CORE_AGENT_WEB_FETCH_TOOL_ID:
		case CORE_AGENT_LIST_DIR_TOOL_ID:
		case CORE_AGENT_TOOL_OPENAI_NAMES.readFile:
		case CORE_AGENT_TOOL_OPENAI_NAMES.grepSearch:
		case CORE_AGENT_TOOL_OPENAI_NAMES.webSearch:
		case CORE_AGENT_TOOL_OPENAI_NAMES.webFetch:
		case CORE_AGENT_TOOL_OPENAI_NAMES.listDir:
			return CoreAgentToolKind.ReadOnly;
		case ManageTodoListToolToolId:
		case 'todo':
			return CoreAgentToolKind.StateUi;
		case AskQuestionsToolId:
		case ReviewPlanToolId:
		case CORE_AGENT_TOOL_OPENAI_NAMES.askQuestions:
		case CORE_AGENT_TOOL_OPENAI_NAMES.reviewPlan:
			return CoreAgentToolKind.Interactive;
		case CORE_AGENT_RUN_SUBAGENT_TOOL_ID:
		case CORE_AGENT_SHELL_JOB_TOOL_ID:
		case RunSubagentToolId:
		case CORE_AGENT_TOOL_OPENAI_NAMES.runSubagent:
		case CORE_AGENT_TOOL_OPENAI_NAMES.runShellJob:
			return CoreAgentToolKind.LongRunning;
		case CORE_AGENT_REPLACE_STRING_TOOL_ID:
		case CORE_AGENT_APPLY_PATCH_TOOL_ID:
		case CORE_AGENT_RUN_SHELL_TOOL_ID:
		case TaskCompleteToolId:
		case CORE_AGENT_TOOL_OPENAI_NAMES.replaceString:
		case CORE_AGENT_TOOL_OPENAI_NAMES.applyPatch:
		case CORE_AGENT_TOOL_OPENAI_NAMES.runShell:
		case CORE_AGENT_TOOL_OPENAI_NAMES.taskComplete:
		default:
			return CoreAgentToolKind.Mutating;
	}
}

export function canParallelizeToolKind(kind: CoreAgentToolKind): boolean {
	return kind === CoreAgentToolKind.ReadOnly || kind === CoreAgentToolKind.StateUi;
}

export function shouldSerializeBatch(calls: readonly ICoreAgentScheduledToolCall[]): boolean {
	if (calls.length <= 1) {
		return true;
	}
	const kinds = calls.map(call => classifyCoreAgentTool(call.toolId ?? call.name));
	if (kinds.some(kind => kind === CoreAgentToolKind.Mutating || kind === CoreAgentToolKind.Interactive || kind === CoreAgentToolKind.LongRunning)) {
		return true;
	}
	return false;
}

export async function runWithBoundedConcurrency<T>(
	items: readonly T[],
	limit: number,
	fn: (item: T, index: number) => Promise<void>,
): Promise<void> {
	const workers = Math.max(1, Math.min(limit, items.length));
	let next = 0;
	const runWorker = async () => {
		while (next < items.length) {
			const index = next++;
			await fn(items[index]!, index);
		}
	};
	await Promise.all(Array.from({ length: workers }, () => runWorker()));
}

export async function executeCoreAgentToolBatch<T>(
	calls: readonly ICoreAgentScheduledToolCall[],
	invoke: (call: ICoreAgentScheduledToolCall, token: CancellationToken) => Promise<T>,
	token: CancellationToken,
	options: { readonly parallel: boolean; readonly maxParallel?: number } = { parallel: true },
): Promise<ICoreAgentScheduledToolResult<T>[]> {
	const results: ICoreAgentScheduledToolResult<T>[] = new Array(calls.length);
	const serialize = !options.parallel || shouldSerializeBatch(calls) || token.isCancellationRequested;
	const maxParallel = options.maxParallel ?? CORE_AGENT_DEFAULT_MAX_PARALLEL_TOOLS;

	const runOne = async (call: ICoreAgentScheduledToolCall, index: number): Promise<void> => {
		if (token.isCancellationRequested) {
			results[index] = { call, error: new Error('Cancelled'), durationMs: 0 };
			return;
		}
		const started = Date.now();
		try {
			const value = await invoke(call, token);
			results[index] = { call, value, durationMs: Date.now() - started };
		} catch (error) {
			results[index] = { call, error, durationMs: Date.now() - started };
		}
	};

	if (serialize) {
		for (let i = 0; i < calls.length; i++) {
			await runOne(calls[i]!, i);
		}
		return results;
	}

	await runWithBoundedConcurrency(calls, maxParallel, runOne);
	return results;
}
