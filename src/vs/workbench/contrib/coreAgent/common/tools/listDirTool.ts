/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { localize } from '../../../../../nls.js';
import { IFileService, IFileStat } from '../../../../../platform/files/common/files.js';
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
import { CORE_AGENT_LIST_DIR_MAX_ENTRIES, CORE_AGENT_LIST_DIR_MAX_OUTPUT_CHARS, CORE_AGENT_LIST_DIR_TOOL_ID } from '../coreAgentConstants.js';
import { createCoreAgentToolErrorResult, formatMissingParameterError, getStringParam, normalizeToolParameters, resolveCoreAgentToolPath, truncateToolOutputText } from './coreAgentToolUtils.js';

export interface ICoreAgentListDirParams {
	path: string;
	maxDepth?: number;
	pattern?: string;
}

export const CoreAgentListDirToolData: IToolData = {
	id: CORE_AGENT_LIST_DIR_TOOL_ID,
	toolReferenceName: 'list_dir',
	displayName: localize('coreAgent.listDir.displayName', 'List Directory'),
	modelDescription: 'List directory contents. Use instead of ls/find. Independent list_dir calls may be batched in the same turn as other read/search tools. REQUIRED: path. Optional: maxDepth (default 1), pattern glob. Example: list_dir({"path":"src","maxDepth":2,"pattern":"*.ts"})',
	source: ToolDataSource.Internal,
	alwaysDisplayInputOutput: true,
	inputSchema: {
		type: 'object',
		required: ['path'],
		properties: {
			path: { type: 'string', description: 'Absolute or workspace-relative directory path. Always required — never call with {}.' },
			maxDepth: { type: 'number', description: 'Directory depth to include. Defaults to 1. Capped at 4.' },
			pattern: { type: 'string', description: 'Optional glob-like name filter such as *.ts.' },
		},
	},
};

export class CoreAgentListDirTool implements IToolImpl {

	constructor(
		@IFileService private readonly _fileService: IFileService,
		@IWorkspaceContextService private readonly _workspaceContextService: IWorkspaceContextService,
	) { }

	async prepareToolInvocation(context: IToolInvocationPreparationContext, _token: CancellationToken): Promise<IPreparedToolInvocation | undefined> {
		const params = normalizeToolParameters(context.parameters);
		const pathParam = getStringParam(params, ['path', 'directory', 'dir']) ?? '?';
		let uriLabel = pathParam;
		try {
			uriLabel = resolveCoreAgentToolPath(pathParam, context.workingDirectory, this._workspaceContextService).fsPath;
		} catch {
			// keep raw path for display when invalid
		}
		return {
			invocationMessage: localize('coreAgent.listDir.invocation', 'Listing {0}', uriLabel),
			pastTenseMessage: localize('coreAgent.listDir.pastTense', 'Listed {0}', uriLabel),
		};
	}

	async invoke(invocation: IToolInvocation, _countTokens: CountTokensCallback, _progress: ToolProgress, token: CancellationToken): Promise<IToolResult> {
		const params = normalizeToolParameters(invocation.parameters);
		const pathParam = getStringParam(params, ['path', 'directory', 'dir']);
		if (!pathParam) {
			return createCoreAgentToolErrorResult(formatMissingParameterError(
				'list_dir',
				'path',
				'list_dir({ "path": "." })',
				'list_dir({ "path": "src" })',
			));
		}

		let uri;
		try {
			uri = resolveCoreAgentToolPath(pathParam, invocation.context?.workingDirectory, this._workspaceContextService);
		} catch (err) {
			const message = err instanceof Error ? err.message : String(err);
			return createCoreAgentToolErrorResult(message);
		}

		let stat;
		try {
			stat = await this._fileService.resolve(uri, { resolveMetadata: false });
		} catch (err) {
			const message = err instanceof Error ? err.message : String(err);
			return createCoreAgentToolErrorResult(localize('coreAgent.listDir.failed', 'Could not list directory: {0}', message));
		}

		if (!stat.children?.length) {
			return createToolSimpleTextResult(localize('coreAgent.listDir.empty', 'Directory is empty.'));
		}
		const maxDepth = Math.max(1, Math.min(4, typeof params.maxDepth === 'number' ? Math.floor(params.maxDepth) : 1));
		const pattern = getStringParam(params, ['pattern', 'glob']);
		const lines = await collectDirectoryLines(this._fileService, stat, '', maxDepth, 1, pattern);
		if (lines.length === 0) {
			return createToolSimpleTextResult(localize('coreAgent.listDir.empty', 'Directory is empty.'));
		}
		const formatted = truncateToolOutputText(lines, {
			maxLines: CORE_AGENT_LIST_DIR_MAX_ENTRIES,
			maxChars: CORE_AGENT_LIST_DIR_MAX_OUTPUT_CHARS,
			truncatedMessage: localize('coreAgent.listDir.truncated', '(truncated)'),
		});
		return createToolSimpleTextResult(formatted.text);
	}
}

async function collectDirectoryLines(
	fileService: IFileService,
	stat: IFileStat,
	prefix: string,
	maxDepth: number,
	depth: number,
	pattern: string | undefined,
): Promise<string[]> {
	const children = [...(stat.children ?? [])].sort((a, b) => a.name.localeCompare(b.name));
	const lines: string[] = [];
	for (const child of children) {
		const label = child.isDirectory ? `${child.name}/` : child.name;
		if (!child.isDirectory && !matchesListPattern(child.name, pattern)) {
			continue;
		}
		if (!child.isDirectory || matchesListPattern(child.name, pattern) || !pattern) {
			if (!child.isDirectory || !pattern || matchesListPattern(child.name, pattern)) {
				lines.push(`${prefix}${label}`);
			} else if (child.isDirectory) {
				lines.push(`${prefix}${label}`);
			}
		}
		if (child.isDirectory && depth < maxDepth) {
			try {
				const nested = await fileService.resolve(child.resource, { resolveMetadata: false });
				lines.push(...await collectDirectoryLines(fileService, nested, `${prefix}  `, maxDepth, depth + 1, pattern));
			} catch {
				// skip unreadable children
			}
		}
	}
	return lines;
}

function matchesListPattern(name: string, pattern: string | undefined): boolean {
	if (!pattern) {
		return true;
	}
	const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.');
	return new RegExp(`^${escaped}$`, 'i').test(name);
}
