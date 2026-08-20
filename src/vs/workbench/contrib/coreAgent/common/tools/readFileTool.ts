/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { isEqual } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { basename } from '../../../../../base/common/path.js';
import { localize } from '../../../../../nls.js';
import { ITreeSitterLibraryService } from '../../../../../editor/common/services/treeSitter/treeSitterLibraryService.js';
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
import { IFileSkeletonParser, tryFormatFileSkeleton } from '../codeIndex/tryFormatFileSkeleton.js';
import { TreeSitterIndexParser } from '../codeIndex/treeSitterIndexParser.js';
import { CORE_AGENT_READ_FILE_SMALL_MAX_BYTES, CORE_AGENT_READ_FILE_SMALL_MAX_LINES, CORE_AGENT_READ_FILE_TOOL_ID, CORE_AGENT_TOOL_OPENAI_NAMES } from '../coreAgentConstants.js';
import { clampLineRange, createCoreAgentToolErrorResult, formatFileContentsWithLineNumbers, formatMissingParameterError, getStringParam, normalizeToolParameters, resolveCoreAgentToolPath } from './coreAgentToolUtils.js';
import { formatCoreAgentToolResult } from './coreAgentToolResult.js';

export interface ICoreAgentReadFileParams {
	filePath: string;
	offset?: number;
	limit?: number;
}

export const CoreAgentReadFileToolData: IToolData = {
	id: CORE_AGENT_READ_FILE_TOOL_ID,
	toolReferenceName: 'read_file',
	displayName: localize('coreAgent.readFile.displayName', 'Read File'),
	modelDescription: 'Read file contents. Small files may be read without a range. Large unscoped source files return a compact skeleton (imports, types, signatures with line ranges). Pass offset/limit or ranges to read bodies. Independent reads may be batched in the same turn as other read/search tools. REQUIRED: filePath. Example: read_file({"filePath":"src/foo.ts"})',
	source: ToolDataSource.Internal,
	alwaysDisplayInputOutput: true,
	inputSchema: {
		type: 'object',
		required: ['filePath'],
		properties: {
			filePath: { type: 'string', description: 'Absolute or workspace-relative path to the file.' },
			offset: { type: 'number', description: 'Optional 1-based line number to start reading from.' },
			limit: { type: 'number', description: 'Optional maximum number of lines to read.' },
			ranges: {
				type: 'array',
				description: 'Optional additional line ranges to read in one call.',
				items: {
					type: 'object',
					properties: {
						offset: { type: 'number' },
						limit: { type: 'number' },
					},
				},
			},
		},
	},
};

export class CoreAgentReadFileTool implements IToolImpl {

	private readonly _indexParser: IFileSkeletonParser;

	constructor(
		indexParser: IFileSkeletonParser | undefined,
		@IFileService private readonly _fileService: IFileService,
		@IWorkspaceContextService private readonly _workspaceContextService: IWorkspaceContextService,
		@ITreeSitterLibraryService treeSitterLibraryService: ITreeSitterLibraryService,
	) {
		this._indexParser = indexParser ?? new TreeSitterIndexParser(treeSitterLibraryService);
	}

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
		const extraRanges = parseReadRanges(params.ranges);
		const hasRange = offset !== undefined || limit !== undefined || extraRanges.length > 0;
		const content = await this._fileService.readFile(uri, undefined, token);
		const text = content.value.toString();
		const lines = text.split(/\r?\n/);
		const isSource = !!languageFromFilePath(uri.path);
		const isLarge = lines.length > CORE_AGENT_READ_FILE_SMALL_MAX_LINES || (stat.size ?? text.length) > CORE_AGENT_READ_FILE_SMALL_MAX_BYTES;
		if (isSource && isLarge && !hasRange) {
			const skeleton = await tryFormatFileSkeleton({
				filePath: uri.path,
				text,
				size: stat.size ?? text.length,
				parser: this._indexParser,
			});
			if (skeleton) {
				return createToolSimpleTextResult(formatCoreAgentToolResult({
					status: 'ok',
					summary: `Skeleton of ${filePath} (${lines.length} lines). Pass offset/limit to read function bodies.`,
					details: skeleton,
				}));
			}
		}

		const ranges = extraRanges.length
			? extraRanges
			: [{ offset: offset ?? 1, limit: limit ?? (isLarge ? 200 : lines.length) }];
		const chunks: string[] = [];
		for (const range of ranges) {
			const { start, end } = clampLineRange(lines.length, range.offset, range.limit);
			const slice = lines.slice(start - 1, end);
			const formatted = formatFileContentsWithLineNumbers(slice, start);
			const suffix = end < lines.length ? `\n... (${lines.length - end} more lines)` : '';
			chunks.push(formatted + suffix);
		}
		const details = chunks.join('\n\n');
		const truncated = details.includes('more lines');
		const { readFile } = CORE_AGENT_TOOL_OPENAI_NAMES;
		return createToolSimpleTextResult(formatCoreAgentToolResult({
			status: 'ok',
			summary: `Read ${filePath} (${lines.length} lines).`,
			details,
			truncated,
			suggestedAction: isSource && isLarge && !hasRange && truncated
				? `${readFile}({ "filePath": "${filePath}", "offset": 201, "limit": 80 })`
				: undefined,
		}));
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

function parseReadRanges(value: unknown): { offset: number; limit: number }[] {
	if (!Array.isArray(value)) {
		return [];
	}
	const ranges: { offset: number; limit: number }[] = [];
	for (const item of value) {
		if (!item || typeof item !== 'object') {
			continue;
		}
		const offset = readPositiveInt((item as { offset?: unknown }).offset);
		const limit = readPositiveInt((item as { limit?: unknown }).limit);
		if (offset !== undefined && limit !== undefined) {
			ranges.push({ offset, limit });
		}
	}
	return ranges;
}

function readPositiveInt(value: unknown): number | undefined {
	if (typeof value !== 'number' || !Number.isFinite(value) || value < 1) {
		return undefined;
	}
	return Math.floor(value);
}
