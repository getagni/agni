/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Agni. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0. See LICENSE.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import { ChatMessageRole, AgentMessage, MessagePart, ToolResultPart, ToolCallPart, AskQuestionsToolId, ManageTodoListToolToolId, ReviewPlanToolId, TaskCompleteToolId, ToolDefinition, ToolTextPart } from '../contracts.js';
import {
	CORE_AGENT_APPLY_PATCH_TOOL_ID,
	CORE_AGENT_GREP_SEARCH_TOOL_ID,
	CORE_AGENT_WEB_SEARCH_TOOL_ID,
	CORE_AGENT_WEB_FETCH_TOOL_ID,
	CORE_AGENT_LIST_DIR_TOOL_ID,
	CORE_AGENT_READ_FILE_TOOL_ID,
	CORE_AGENT_REPLACE_STRING_TOOL_ID,
	CORE_AGENT_RUN_SHELL_TOOL_ID,
	CORE_AGENT_SHELL_JOB_TOOL_ID,
	CORE_AGENT_TOOL_OPENAI_NAMES,
} from '../coreAgentConstants.js';
import { CoreAgentHarnessMode } from './coreAgentHarnessTypes.js';

const CORE_AGENT_EXECUTION_TOOL_IDS: readonly string[] = [
	CORE_AGENT_READ_FILE_TOOL_ID,
	CORE_AGENT_GREP_SEARCH_TOOL_ID,
	CORE_AGENT_WEB_SEARCH_TOOL_ID,
	CORE_AGENT_WEB_FETCH_TOOL_ID,
	CORE_AGENT_LIST_DIR_TOOL_ID,
	CORE_AGENT_REPLACE_STRING_TOOL_ID,
	CORE_AGENT_APPLY_PATCH_TOOL_ID,
	CORE_AGENT_RUN_SHELL_TOOL_ID,
	CORE_AGENT_SHELL_JOB_TOOL_ID,
	AskQuestionsToolId,
	ManageTodoListToolToolId,
	TaskCompleteToolId,
];

const PLAN_TOOL_IDS: readonly string[] = [
	CORE_AGENT_READ_FILE_TOOL_ID,
	CORE_AGENT_GREP_SEARCH_TOOL_ID,
	CORE_AGENT_WEB_SEARCH_TOOL_ID,
	CORE_AGENT_WEB_FETCH_TOOL_ID,
	CORE_AGENT_LIST_DIR_TOOL_ID,
	ReviewPlanToolId,
	AskQuestionsToolId,
];

export function getCoreAgentToolIdsForMode(mode: CoreAgentHarnessMode): readonly string[] {
	switch (mode) {
		case CoreAgentHarnessMode.Plan:
			return PLAN_TOOL_IDS;
		case CoreAgentHarnessMode.Agent:
		default:
			return CORE_AGENT_EXECUTION_TOOL_IDS;
	}
}

export function resolveCoreAgentTools(mode: CoreAgentHarnessMode, allTools: Iterable<ToolDefinition>): ToolDefinition[] {
	const allowed = new Set(getCoreAgentToolIdsForMode(mode));
	const result: ToolDefinition[] = [];
	for (const tool of allTools) {
		if (allowed.has(tool.id)) {
			result.push(overlayCoreAgentToolData(tool));
		}
	}
	return result;
}

function overlayCoreAgentToolData(tool: ToolDefinition): ToolDefinition {
	if (tool.id === TaskCompleteToolId) {
		return {
			...tool,
			toolReferenceName: CORE_AGENT_TOOL_OPENAI_NAMES.taskComplete,
			modelDescription: 'Signal verified completion of an autonomous task. Use when acceptance criteria are met and recorded tool results prove them. Earlier failed tool calls do not block completion after the task is corrected and verified. Do not use after incomplete work or mutations without post-change verification unless the user waived checks. REQUIRED: summary.',
			inputSchema: {
				type: 'object',
				required: ['summary'],
				properties: {
					summary: { type: 'string', description: 'Brief summary of what was accomplished.' },
					acceptanceCriteria: { type: 'array', items: { type: 'string' }, description: 'Criteria that were satisfied.' },
				},
			},
		};
	}
	if (tool.id === ManageTodoListToolToolId) {
		return {
			...tool,
			modelDescription: 'Track outcome-based milestones with verification criteria. Use when the task has three or more distinct deliverables. Do not use for single-step edits or as a standalone/no-op round. Pair every update with real work in the same tool batch and include the complete todoList every time.',
		};
	}
	if (tool.id === AskQuestionsToolId) {
		return { ...tool, toolReferenceName: CORE_AGENT_TOOL_OPENAI_NAMES.askQuestions };
	}
	if (tool.id === ReviewPlanToolId) {
		return { ...tool, toolReferenceName: CORE_AGENT_TOOL_OPENAI_NAMES.reviewPlan };
	}
	return tool;
}

export function toolResultToChatMessagePart(toolCallId: string, content: readonly ToolTextPart[], isError?: boolean | string): ToolResultPart {
	return {
		type: 'tool_result',
		toolCallId,
		value: content.map(part => ({ type: 'text', value: part.value })),
		isError: !!isError,
	};
}

export function assistantMessageFromResponse(text: string, toolUses: ToolCallPart[]): AgentMessage {
	const content: MessagePart[] = [];
	if (text) {
		content.push({ type: 'text', value: text });
	}
	content.push(...toolUses.map(toolUse => ({
		type: 'tool_use' as const,
		name: toolUse.name,
		toolCallId: toolUse.toolCallId,
		parameters: toolUse.parameters,
	})));
	return {
		role: ChatMessageRole.Assistant,
		content,
	};
}

export function stringifyToolResultContent(content: readonly { kind: string; value?: unknown }[]): string {
	return content.map(part => {
		if (part.kind === 'text' && typeof part.value === 'string') {
			return part.value;
		}
		return '';
	}).filter(Boolean).join('\n');
}
