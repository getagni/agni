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
import { TerminalToolId } from '../../../chat/common/tools/terminalToolIds.js';
import {
	CORE_AGENT_GREP_SEARCH_TOOL_ID,
	CORE_AGENT_LIST_DIR_TOOL_ID,
	CORE_AGENT_READ_FILE_TOOL_ID,
	CORE_AGENT_REPLACE_STRING_TOOL_ID,
} from '../coreAgentConstants.js';
import { getToolOpenAiName } from '../openAiChatCompletions.js';
import { CoreAgentHarnessMode } from './coreAgentHarnessTypes.js';

const AGENT_TOOL_IDS: readonly string[] = [
	CORE_AGENT_READ_FILE_TOOL_ID,
	CORE_AGENT_GREP_SEARCH_TOOL_ID,
	CORE_AGENT_LIST_DIR_TOOL_ID,
	CORE_AGENT_REPLACE_STRING_TOOL_ID,
	TerminalToolId.RunInTerminal,
	TerminalToolId.GetTerminalOutput,
	AskQuestionsToolId,
	ManageTodoListToolToolId,
];

const ASK_TOOL_IDS: readonly string[] = [
	CORE_AGENT_READ_FILE_TOOL_ID,
	CORE_AGENT_GREP_SEARCH_TOOL_ID,
	CORE_AGENT_LIST_DIR_TOOL_ID,
];

const EDIT_TOOL_IDS: readonly string[] = [
	CORE_AGENT_READ_FILE_TOOL_ID,
	CORE_AGENT_GREP_SEARCH_TOOL_ID,
	CORE_AGENT_LIST_DIR_TOOL_ID,
	CORE_AGENT_REPLACE_STRING_TOOL_ID,
];

const PLAN_TOOL_IDS: readonly string[] = [
	...ASK_TOOL_IDS,
	ReviewPlanToolId,
	AskQuestionsToolId,
];

export function getCoreAgentToolIdsForMode(mode: CoreAgentHarnessMode): readonly string[] {
	switch (mode) {
		case CoreAgentHarnessMode.Ask:
			return ASK_TOOL_IDS;
		case CoreAgentHarnessMode.Edit:
			return EDIT_TOOL_IDS;
		case CoreAgentHarnessMode.Plan:
			return PLAN_TOOL_IDS;
		case CoreAgentHarnessMode.Agent:
		default:
			return AGENT_TOOL_IDS;
	}
}

export function resolveCoreAgentTools(mode: CoreAgentHarnessMode, allTools: Iterable<IToolData>): IToolData[] {
	const allowed = new Set(getCoreAgentToolIdsForMode(mode));
	const result: IToolData[] = [];
	for (const tool of allTools) {
		if (allowed.has(tool.id)) {
			result.push(tool);
		}
	}
	return result;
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

		const assistantText: string[] = [];
		const toolMessages: IChatMessage[] = [];

		for (const part of entry.response) {
			const responsePart = part as IChatProgressResponseContent;
			if (responsePart.kind === 'markdownContent') {
				const markdown = responsePart as IChatMarkdownContent;
				const value = typeof markdown.content === 'string' ? markdown.content : markdown.content.value;
				if (value) {
					assistantText.push(value);
				}
			} else if (responsePart.kind === 'toolInvocationSerialized') {
				const serialized = responsePart as IChatToolInvocationSerialized;
				const toolUseParts: IChatMessagePart[] = [{
					type: 'tool_use',
					name: getToolOpenAiName(serialized.toolId, toolIdToReferenceName(serialized.toolId)),
					toolCallId: serialized.toolCallId,
					parameters: extractSerializedToolParameters(serialized),
				}];
				toolMessages.push({
					role: ChatMessageRole.Assistant,
					content: toolUseParts,
				});
				const toolResult = serializedToolResultToPart(serialized);
				if (toolResult) {
					toolMessages.push({
						role: ChatMessageRole.User,
						content: [toolResult],
					});
				}
			}
		}

		if (assistantText.length > 0) {
			messages.push({
				role: ChatMessageRole.Assistant,
				content: [{ type: 'text', value: assistantText.join('') }],
			});
		}
		messages.push(...toolMessages);
	}
	return messages;
}

function toolIdToReferenceName(toolId: string): string | undefined {
	switch (toolId) {
		case CORE_AGENT_READ_FILE_TOOL_ID: return 'read_file';
		case CORE_AGENT_GREP_SEARCH_TOOL_ID: return 'grep_search';
		case CORE_AGENT_LIST_DIR_TOOL_ID: return 'list_dir';
		case CORE_AGENT_REPLACE_STRING_TOOL_ID: return 'replace_string_in_file';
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
