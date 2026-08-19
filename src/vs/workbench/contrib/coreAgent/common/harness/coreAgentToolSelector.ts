/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { ChatMessageRole, IChatMessage, IChatMessagePart, IChatMessageToolResultPart, IChatResponseToolUsePart } from '../../../chat/common/languageModels.js';
import { IChatAgentHistoryEntry } from '../../../chat/common/participants/chatAgents.js';
import { IChatMarkdownContent, IChatToolInvocationSerialized } from '../../../chat/common/chatService/chatService.js';
import { IChatProgressResponseContent } from '../../../chat/common/model/chatModel.js';
import { isToolResultInputOutputDetails, IToolData, IToolResultTextPart, stringifyPromptTsxPart } from '../../../chat/common/tools/languageModelToolsService.js';
import { AskQuestionsToolId } from '../../../chat/common/tools/builtinTools/askQuestionsTool.js';
import { ManageTodoListToolToolId } from '../../../chat/common/tools/builtinTools/manageTodoListTool.js';
import { ReviewPlanToolId } from '../../../chat/common/tools/builtinTools/reviewPlanTool.js';
import { TaskCompleteToolId } from '../../../chat/common/tools/builtinTools/taskCompleteTool.js';
import {
	CORE_AGENT_APPLY_PATCH_TOOL_ID,
	CORE_AGENT_GREP_SEARCH_TOOL_ID,
	CORE_AGENT_INDEX_FILE_TOOL_ID,
	CORE_AGENT_LIST_DIR_TOOL_ID,
	CORE_AGENT_READ_FILE_TOOL_ID,
	CORE_AGENT_REPLACE_STRING_TOOL_ID,
	CORE_AGENT_RUN_SHELL_TOOL_ID,
	CORE_AGENT_RUN_SUBAGENT_TOOL_ID,
	CORE_AGENT_SHELL_JOB_TOOL_ID,
	CORE_AGENT_TOOL_OPENAI_NAMES,
} from '../coreAgentConstants.js';
import { getToolOpenAiName } from '../openAiChatCompletions.js';
import { CoreAgentHarnessMode } from './coreAgentHarnessTypes.js';

const CORE_AGENT_EXECUTION_TOOL_IDS: readonly string[] = [
	CORE_AGENT_READ_FILE_TOOL_ID,
	CORE_AGENT_INDEX_FILE_TOOL_ID,
	CORE_AGENT_GREP_SEARCH_TOOL_ID,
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
	CORE_AGENT_INDEX_FILE_TOOL_ID,
	CORE_AGENT_GREP_SEARCH_TOOL_ID,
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

export function resolveCoreAgentTools(mode: CoreAgentHarnessMode, allTools: Iterable<IToolData>): IToolData[] {
	const allowed = new Set(getCoreAgentToolIdsForMode(mode));
	const result: IToolData[] = [];
	for (const tool of allTools) {
		if (allowed.has(tool.id)) {
			result.push(overlayCoreAgentToolData(tool));
		}
	}
	return result;
}

function overlayCoreAgentToolData(tool: IToolData): IToolData {
	if (tool.id === TaskCompleteToolId) {
		return {
			...tool,
			toolReferenceName: CORE_AGENT_TOOL_OPENAI_NAMES.taskComplete,
			modelDescription: 'Signal verified completion of an autonomous task. Use when acceptance criteria are met and you can cite evidence tool-call IDs. Do not use after unresolved errors, incomplete todos, or mutations without post-change verification unless the user waived checks. REQUIRED: summary. Provide acceptanceCriteria and evidenceToolCallIds.',
			inputSchema: {
				type: 'object',
				required: ['summary'],
				properties: {
					summary: { type: 'string', description: 'Brief summary of what was accomplished.' },
					acceptanceCriteria: { type: 'array', items: { type: 'string' }, description: 'Criteria that were satisfied.' },
					evidenceToolCallIds: { type: 'array', items: { type: 'string' }, description: 'Tool-call IDs that prove those criteria.' },
					waivedChecks: { type: 'boolean', description: 'Set true only when the user explicitly waived verification.' },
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

export function buildCoreAgentHistoryMessages(history: IChatAgentHistoryEntry[]): IChatMessage[] {
	const messages: IChatMessage[] = [];
	for (const entry of history) {
		if (entry.request.message?.trim()) {
			messages.push({
				role: ChatMessageRole.User,
				content: [{ type: 'text', value: entry.request.message }],
			});
		}

		let pendingText: string[] = [];
		let pendingTools: IChatResponseToolUsePart[] = [];
		const consecutiveSerialized: IChatToolInvocationSerialized[] = [];

		const flushAssistant = () => {
			if (pendingText.length === 0 && pendingTools.length === 0) {
				return;
			}
			messages.push(assistantMessageFromResponse(pendingText.join(''), pendingTools));
			pendingText = [];
			pendingTools = [];
		};

		const flushSerializedTools = () => {
			if (consecutiveSerialized.length === 0) {
				return;
			}
			for (const serialized of consecutiveSerialized) {
				pendingTools.push({
					type: 'tool_use',
					name: getToolOpenAiName(serialized.toolId, toolIdToReferenceName(serialized.toolId)),
					toolCallId: serialized.toolCallId,
					parameters: extractSerializedToolParameters(serialized),
				});
			}
			flushAssistant();
			for (const serialized of consecutiveSerialized) {
				const toolResult = serializedToolResultToPart(serialized);
				if (toolResult) {
					messages.push({
						role: ChatMessageRole.User,
						content: [toolResult],
					});
				}
			}
			consecutiveSerialized.length = 0;
		};

		for (const part of entry.response) {
			const responsePart = part as IChatProgressResponseContent;
			if (responsePart.kind === 'markdownContent') {
				flushSerializedTools();
				const markdown = responsePart as IChatMarkdownContent;
				const value = typeof markdown.content === 'string' ? markdown.content : markdown.content.value;
				if (value) {
					pendingText.push(value);
				}
			} else if (responsePart.kind === 'toolInvocationSerialized') {
				consecutiveSerialized.push(responsePart as IChatToolInvocationSerialized);
			}
		}
		flushSerializedTools();
		flushAssistant();
	}
	return messages;
}

function toolIdToReferenceName(toolId: string): string | undefined {
	switch (toolId) {
		case CORE_AGENT_READ_FILE_TOOL_ID: return CORE_AGENT_TOOL_OPENAI_NAMES.readFile;
		case CORE_AGENT_INDEX_FILE_TOOL_ID: return CORE_AGENT_TOOL_OPENAI_NAMES.indexFile;
		case CORE_AGENT_GREP_SEARCH_TOOL_ID: return CORE_AGENT_TOOL_OPENAI_NAMES.grepSearch;
		case CORE_AGENT_LIST_DIR_TOOL_ID: return CORE_AGENT_TOOL_OPENAI_NAMES.listDir;
		case CORE_AGENT_REPLACE_STRING_TOOL_ID: return CORE_AGENT_TOOL_OPENAI_NAMES.replaceString;
		case CORE_AGENT_APPLY_PATCH_TOOL_ID: return CORE_AGENT_TOOL_OPENAI_NAMES.applyPatch;
		case CORE_AGENT_RUN_SHELL_TOOL_ID: return CORE_AGENT_TOOL_OPENAI_NAMES.runShell;
		case CORE_AGENT_SHELL_JOB_TOOL_ID: return CORE_AGENT_TOOL_OPENAI_NAMES.runShellJob;
		case CORE_AGENT_RUN_SUBAGENT_TOOL_ID: return CORE_AGENT_TOOL_OPENAI_NAMES.runSubagent;
		case AskQuestionsToolId: return CORE_AGENT_TOOL_OPENAI_NAMES.askQuestions;
		case ReviewPlanToolId: return CORE_AGENT_TOOL_OPENAI_NAMES.reviewPlan;
		case TaskCompleteToolId: return CORE_AGENT_TOOL_OPENAI_NAMES.taskComplete;
		case ManageTodoListToolToolId: return ManageTodoListToolToolId;
		default: return undefined;
	}
}

function extractSerializedToolParameters(serialized: IChatToolInvocationSerialized): unknown {
	if (serialized.toolSpecificData?.kind === 'input') {
		return serialized.toolSpecificData.rawInput;
	}
	return {};
}

function serializedToolResultToPart(serialized: IChatToolInvocationSerialized): IChatMessageToolResultPart | undefined {
	const details = serialized.resultDetails;
	if (details && typeof details === 'object' && isToolResultInputOutputDetails(details)) {
		const outputText = details.output.map(part => {
			if (part.type === 'embed') {
				return part.value;
			}
			if (part.type === 'ref') {
				return part.uri.toString();
			}
			return '';
		}).join('\n');
		return {
			type: 'tool_result',
			toolCallId: serialized.toolCallId,
			value: [{ type: 'text', value: outputText || '(empty result)' }],
		};
	}
	return {
		type: 'tool_result',
		toolCallId: serialized.toolCallId,
		value: [{ type: 'text', value: serialized.pastTenseMessage ? String(serialized.pastTenseMessage) : 'Tool completed.' }],
	};
}

export function toolResultToChatMessagePart(toolCallId: string, content: readonly IToolResultTextPart[], isError?: boolean | string): IChatMessageToolResultPart {
	return {
		type: 'tool_result',
		toolCallId,
		value: content.map(part => ({ type: 'text', value: part.value })),
		isError: !!isError,
	};
}

export function assistantMessageFromResponse(text: string, toolUses: IChatResponseToolUsePart[]): IChatMessage {
	const content: IChatMessagePart[] = [];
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
		if (part.kind === 'promptTsx') {
			return stringifyPromptTsxPart({ kind: 'promptTsx', value: part.value });
		}
		return '';
	}).filter(Boolean).join('\n');
}
