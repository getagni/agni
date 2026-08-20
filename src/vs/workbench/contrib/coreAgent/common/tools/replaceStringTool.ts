/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { basename } from '../../../../../base/common/path.js';
import { localize } from '../../../../../nls.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import {
	CountTokensCallback,
	IPreparedToolInvocation,
	IToolData,
	IToolImpl,
	IToolInvocation,
	IToolInvocationPreparationContext,
	IToolResult,
	ToolDataSource,
	ToolProgress,
} from '../../../chat/common/tools/languageModelToolsService.js';
import { createToolSimpleTextResult } from '../../../chat/common/tools/builtinTools/toolHelpers.js';
import { CORE_AGENT_REPLACE_STRING_TOOL_ID } from '../coreAgentConstants.js';
import { CORE_AGENT_EDIT_DO_NOT_REREAD, formatNotFoundHint, formatOccurrenceSnippets, formatSuccessfulReplacementDetails } from './coreAgentEditPreview.js';
import { formatCoreAgentToolResult } from './coreAgentToolResult.js';
import { createCoreAgentToolErrorResult, formatMissingParameterError, getRawStringParam, getStringParam, normalizeToolParameters, resolveCoreAgentToolPath } from './coreAgentToolUtils.js';

export interface ICoreAgentReplaceStringParams {
	filePath: string;
	oldString: string;
	newString: string;
}

export const CoreAgentReplaceStringToolData: IToolData = {
	id: CORE_AGENT_REPLACE_STRING_TOOL_ID,
	toolReferenceName: 'replace_string_in_file',
	displayName: localize('coreAgent.replaceString.displayName', 'Replace String'),
	modelDescription: 'Replace unique text in a file. oldString must match exactly once, including whitespace. The result includes a numbered snippet of the new region — do not re-read the file after success. REQUIRED: filePath, oldString, newString. Example: replace_string_in_file({"filePath":"a.ts","oldString":"x","newString":"y"})',
	source: ToolDataSource.Internal,
	alwaysDisplayInputOutput: true,
	inputSchema: {
		type: 'object',
		required: ['filePath', 'oldString', 'newString'],
		properties: {
			filePath: { type: 'string', description: 'Absolute or workspace-relative path to the file. Always required.' },
			oldString: { type: 'string', description: 'Exact text to replace. Must match exactly once in the file.' },
			newString: { type: 'string', description: 'Replacement text. Use empty string to delete the matched text.' },
		},
	},
};

export class CoreAgentReplaceStringTool implements IToolImpl {

	constructor(
		@IFileService private readonly _fileService: IFileService,
		@IWorkspaceContextService private readonly _workspaceContextService: IWorkspaceContextService,
	) { }

	async prepareToolInvocation(context: IToolInvocationPreparationContext, _token: CancellationToken): Promise<IPreparedToolInvocation | undefined> {
		const params = normalizeToolParameters(context.parameters);
		const filePath = getStringParam(params, ['filePath', 'path', 'target_file']) ?? '?';
		let label = filePath;
		try {
			label = basename(resolveCoreAgentToolPath(filePath, context.workingDirectory, this._workspaceContextService).fsPath);
		} catch {
			// keep raw path when the model omitted or misspelled filePath
		}
		return {
			invocationMessage: localize('coreAgent.replaceString.invocation', 'Editing {0}', label),
			pastTenseMessage: localize('coreAgent.replaceString.pastTense', 'Edited {0}', label),
		};
	}

	async invoke(invocation: IToolInvocation, _countTokens: CountTokensCallback, _progress: ToolProgress, token: CancellationToken): Promise<IToolResult> {
		const params = normalizeToolParameters(invocation.parameters);
		const filePath = getStringParam(params, ['filePath', 'path', 'target_file']);
		const oldString = getRawStringParam(params, ['oldString', 'old_string', 'search', 'find']);
		const newString = getRawStringParam(params, ['newString', 'new_string', 'replace', 'replacement']);

		if (!filePath) {
			return createCoreAgentToolErrorResult(formatMissingParameterError(
				'replace_string_in_file',
				'filePath',
				'replace_string_in_file({ "filePath": "a.ts", "oldString": "x", "newString": "y" })',
			));
		}
		if (oldString === undefined || oldString.length === 0) {
			return createCoreAgentToolErrorResult(formatMissingParameterError(
				'replace_string_in_file',
				'oldString',
				'replace_string_in_file({ "filePath": "a.ts", "oldString": "x", "newString": "y" })',
			));
		}
		if (newString === undefined) {
			return createCoreAgentToolErrorResult(formatMissingParameterError(
				'replace_string_in_file',
				'newString',
				'replace_string_in_file({ "filePath": "a.ts", "oldString": "x", "newString": "y" })',
			));
		}

		let uri;
		try {
			uri = resolveCoreAgentToolPath(filePath, invocation.context?.workingDirectory, this._workspaceContextService);
		} catch (err) {
			const message = err instanceof Error ? err.message : String(err);
			return createCoreAgentToolErrorResult(message);
		}

		let content;
		try {
			content = await this._fileService.readFile(uri, undefined, token);
		} catch (err) {
			const message = err instanceof Error ? err.message : String(err);
			return createCoreAgentToolErrorResult(localize('coreAgent.replaceString.readFailed', 'Could not read file: {0}', message));
		}

		const original = content.value.toString();
		const occurrences = original.split(oldString).length - 1;
		if (occurrences === 0) {
			return createCoreAgentToolErrorResult(formatCoreAgentToolResult({
				status: 'error',
				summary: localize('coreAgent.replaceString.notFound', 'Could not find the specified text in {0}.', uri.fsPath),
				retryable: true,
				suggestedAction: 'Retry with unique oldString from the snippets below. Do not re-read the whole file.',
				details: formatNotFoundHint(original, oldString),
			}));
		}
		if (occurrences > 1) {
			return createCoreAgentToolErrorResult(formatCoreAgentToolResult({
				status: 'error',
				summary: localize('coreAgent.replaceString.multipleMatches', 'Found {0} matches in {1}. Provide more context to make the match unique.', occurrences, uri.fsPath),
				retryable: true,
				suggestedAction: 'Expand oldString with surrounding lines from the match snippets. Do not re-read the whole file.',
				details: formatOccurrenceSnippets(original, oldString),
			}));
		}
		const replacementStart = original.indexOf(oldString);
		const updated = original.replace(oldString, newString);
		try {
			await this._fileService.writeFile(uri, VSBuffer.fromString(updated));
		} catch (err) {
			const message = err instanceof Error ? err.message : String(err);
			return createCoreAgentToolErrorResult(localize('coreAgent.replaceString.writeFailed', 'Could not write file: {0}', message));
		}
		return createToolSimpleTextResult(formatCoreAgentToolResult({
			status: 'ok',
			summary: localize('coreAgent.replaceString.success', 'Updated {0}.', uri.fsPath),
			suggestedAction: CORE_AGENT_EDIT_DO_NOT_REREAD,
			details: formatSuccessfulReplacementDetails(updated, replacementStart, newString),
		}));
	}
}
