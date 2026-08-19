/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { isEqual } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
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
import { languageFromFilePath } from '../codeIndex/codeIndex.js';
import { CORE_AGENT_READ_FILE_TOOL_ID, CORE_AGENT_TOOL_OPENAI_NAMES } from '../coreAgentConstants.js';
import { clampLineRange, createCoreAgentToolErrorResult, formatFileContentsWithLineNumbers, formatMissingParameterError, getStringParam, normalizeToolParameters, resolveCoreAgentToolPath } from './coreAgentToolUtils.js';

export interface ICoreAgentReadFileParams {
	filePath: string;
	offset?: number;
	limit?: number;
}

export const CoreAgentReadFileToolData: IToolData = {
	id: CORE_AGENT_READ_FILE_TOOL_ID,
	toolReferenceName: 'read_file',
	displayName: localize('coreAgent.readFile.displayName', 'Read File'),
	modelDescription: 'Read a line range from a file. ALWAYS call index first on source files (.ts, .js, .py, .rs, ...), then pass offset and limit from the skeleton. offset and limit are REQUIRED. Example: read_file({"filePath":"src/foo.ts","offset":10,"limit":40})',
	source: ToolDataSource.Internal,
	alwaysDisplayInputOutput: true,
	inputSchema: {
		type: 'object',
		required: ['filePath', 'offset', 'limit'],
		properties: {
			filePath: { type: 'string', description: 'Absolute or workspace-relative path to the file.' },
			offset: { type: 'number', description: '1-based line number to start reading from. Get this from index on source files.' },
			limit: { type: 'number', description: 'Maximum number of lines to read. Get the range size from index on source files.' },
		},
	},
};

export class CoreAgentReadFileTool implements IToolImpl {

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
			// keep raw path
		}
		return {
			invocationMessage: localize('coreAgent.readFile.invocation', 'Reading {0}', label),
			pastTenseMessage: localize('coreAgent.readFile.pastTense', 'Read {0}', label),
		};
	}

	async invoke(invocation: IToolInvocation, _countTokens: CountTokensCallback, _progress: ToolProgress, token: CancellationToken): Promise<IToolResult> {
		const params = normalizeToolParameters(invocation.parameters);
		const filePath = getStringParam(params, ['filePath', 'path', 'target_file']);
		if (!filePath) {
			return createCoreAgentToolErrorResult(formatMissingParameterError(
				'read_file',
				'filePath',
				'read_file({ "filePath": "src/foo.ts", "offset": 10, "limit": 40 })',
				'read_file({ "filePath": "package.json" })',
			));
		}

		let uri;
		try {
			uri = resolveCoreAgentToolPath(filePath, invocation.context?.workingDirectory, this._workspaceContextService);
			this._assertInWorkspace(uri, invocation.context?.workingDirectory);
		} catch (err) {
			const message = err instanceof Error ? err.message : String(err);
			return createCoreAgentToolErrorResult(message);
		}

		let stat;
		try {
			stat = await this._fileService.stat(uri);
		} catch (err) {
			const message = err instanceof Error ? err.message : String(err);
			return createCoreAgentToolErrorResult(localize('coreAgent.readFile.failed', 'Could not read file: {0}', message));
		}

		if (stat.isDirectory) {
			return createCoreAgentToolErrorResult(localize('coreAgent.readFile.isDirectory', '{0} is a directory.', uri.fsPath));
		}

		const offset = readPositiveInt(params.offset);
		const limit = readPositiveInt(params.limit);
		if (languageFromFilePath(uri.path) && (offset === undefined || limit === undefined)) {
			const { indexFile, readFile } = CORE_AGENT_TOOL_OPENAI_NAMES;
			return createCoreAgentToolErrorResult(localize(
				'coreAgent.readFile.indexFirst',
				'Do not read source files without offset and limit. Call {0}({{ "filePath": "{2}" }}) first to get line ranges, then {1}({{ "filePath": "{2}", "offset": 10, "limit": 40 }}).',
				indexFile,
				readFile,
				filePath,
			));
		}

		const content = await this._fileService.readFile(uri, undefined, token);
		const text = content.value.toString();
		const lines = text.split(/\r?\n/);
		const { start, end } = clampLineRange(lines.length, offset ?? 1, limit ?? 2000);
		const slice = lines.slice(start - 1, end);
		const formatted = formatFileContentsWithLineNumbers(slice, start);
		const suffix = end < lines.length ? `\n\n... (${lines.length - end} more lines)` : '';
		return createToolSimpleTextResult(formatted + suffix);
	}

	private _assertInWorkspace(uri: URI, workingDirectory?: URI): void {
		const folders = this._workspaceContextService.getWorkspace().folders;
		const bases = workingDirectory ? [workingDirectory, ...folders.map(f => f.uri)] : folders.map(f => f.uri);
		if (bases.some(base => isEqual(base, uri) || uri.fsPath.startsWith(base.fsPath + '/'))) {
			return;
		}
		throw new Error(localize('coreAgent.pathOutsideWorkspace', 'Path is outside the workspace: {0}', uri.fsPath));
	}
}

function readPositiveInt(value: unknown): number | undefined {
	if (typeof value !== 'number' || !Number.isFinite(value) || value < 1) {
		return undefined;
	}
	return Math.floor(value);
}
