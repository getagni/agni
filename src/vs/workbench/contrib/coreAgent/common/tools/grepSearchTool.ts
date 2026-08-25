/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { basename, dirname } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize } from '../../../../../nls.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { IFolderQuery, ISearchComplete, ISearchService, QueryType, resultIsMatch } from '../../../../services/search/common/search.js';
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
import {
	CORE_AGENT_GREP_MAX_MATCH_LINES,
	CORE_AGENT_GREP_MAX_OUTPUT_CHARS,
	CORE_AGENT_GREP_MAX_PREVIEW_CHARS,
	CORE_AGENT_GREP_SEARCH_TOOL_ID,
} from '../coreAgentConstants.js';
import {
	createCoreAgentToolErrorResult,
	formatMissingParameterError,
	getStringParam,
	normalizeToolParameters,
	resolveCoreAgentToolPath,
	truncateToolOutputText,
} from './coreAgentToolUtils.js';

export interface ICoreAgentGrepSearchParams {
	query: string;
	isRegexp?: boolean;
}

export const CoreAgentGrepSearchToolData: IToolData = {
	id: CORE_AGENT_GREP_SEARCH_TOOL_ID,
	toolReferenceName: 'grep_search',
	displayName: localize('coreAgent.grepSearch.displayName', 'Grep Search'),
	modelDescription: 'Search file contents. Use instead of grep/rg in the terminal. Default matching is literal text. Set isRegexp true only for regular expressions. Call multiple independent grep_search queries in the same turn. REQUIRED: query. Optional: path, glob, include, exclude, maxResults, surroundingContext. Example: grep_search({"query":"authentication","path":"src"})',
	source: ToolDataSource.Internal,
	alwaysDisplayInputOutput: true,
	inputSchema: {
		type: 'object',
		required: ['query'],
		properties: {
			query: { type: 'string', description: 'Text or regex pattern to search for. Always required — never call with {}.' },
			isRegexp: { type: 'boolean', description: 'Set to true for regex search. Defaults to false (literal).' },
			path: { type: 'string', description: 'Optional workspace-relative file or directory to search in.' },
			glob: { type: 'string', description: 'Optional glob include pattern such as **/*.ts.' },
			include: { type: 'string', description: 'Optional include glob; alias of glob.' },
			exclude: { type: 'string', description: 'Optional exclude glob.' },
			maxResults: { type: 'number', description: 'Maximum match lines to return.' },
			surroundingContext: { type: 'number', description: 'Context lines around each match.' },
		},
	},
};

export type ParsedGrepSearchParams =
	| { ok: true; query: string; isRegexp: boolean; path?: string; include?: string; exclude?: string; maxResults?: number; surroundingContext?: number }
	| { ok: false; error: string };

export function parseGrepSearchParams(parameters: unknown): ParsedGrepSearchParams {
	const params = normalizeToolParameters(parameters);
	const query = getStringParam(params, ['query', 'pattern', 'search', 'searchTerm', 'q']);
	if (!query) {
		return {
			ok: false,
			error: formatMissingParameterError(
				'grep_search',
				'query',
				'grep_search({ "query": "search term", "isRegexp": true })',
				'grep_search({ "query": "hiking" })',
			),
		};
	}

	const isRegexp = params.isRegexp === true
		|| params.isRegExp === true
		|| params.regex === true
		|| params.regexp === true
		? true
		: false;

	const path = getStringParam(params, ['path', 'folder', 'dir']);
	const include = getStringParam(params, ['include', 'glob']);
	const exclude = getStringParam(params, ['exclude']);
	const maxResults = typeof params.maxResults === 'number' && params.maxResults > 0 ? Math.floor(params.maxResults) : undefined;
	const surroundingContext = typeof params.surroundingContext === 'number' && params.surroundingContext > 0 ? Math.floor(params.surroundingContext) : (typeof params.context === 'number' && params.context > 0 ? Math.floor(params.context) : undefined);

	return { ok: true, query, isRegexp, path, include, exclude, maxResults, surroundingContext };
}

export function formatGrepSearchResults(
	searchResult: ISearchComplete,
	options: {
		maxMatchLines: number;
		maxOutputChars: number;
		maxPreviewChars: number;
		truncatedMessage: string;
	},
): { text: string; truncated: boolean } {
	const rawLines: string[] = [];
	for (const match of searchResult.results) {
		for (const fileResult of match.results ?? []) {
			if (!resultIsMatch(fileResult)) {
				continue;
			}
			const line = (fileResult.rangeLocations[0]?.source?.startLineNumber ?? 0) + 1;
			let preview = fileResult.previewText.trim();
			if (preview.length > options.maxPreviewChars) {
				preview = `${preview.slice(0, options.maxPreviewChars)}…`;
			}
			rawLines.push(`${match.resource.fsPath}:${line}: ${preview}`);
			if (rawLines.length >= options.maxMatchLines) {
				break;
			}
		}
		if (rawLines.length >= options.maxMatchLines) {
			break;
		}
	}

	if (rawLines.length === 0) {
		return { text: '', truncated: false };
	}

	let truncated = searchResult.limitHit === true || rawLines.length >= options.maxMatchLines;
	const formatted = truncateToolOutputText(rawLines, {
		maxLines: options.maxMatchLines,
		maxChars: options.maxOutputChars,
		truncatedMessage: options.truncatedMessage,
	});
	truncated = truncated || formatted.truncated;

	return { text: formatted.text, truncated };
}

export function toGrepSearchFolderQuery(resource: URI, isDirectory: boolean): IFolderQuery {
	if (!isDirectory) {
		return {
			folder: dirname(resource),
			includePattern: { [escapeGrepGlob(basename(resource))]: true },
		};
	}
	return { folder: resource };
}

function escapeGrepGlob(value: string): string {
	return value.replace(/([?*[\]])/g, '[$1]');
}

export class CoreAgentGrepSearchTool implements IToolImpl {

	constructor(
		@ISearchService private readonly _searchService: ISearchService,
		@IWorkspaceContextService private readonly _workspaceContextService: IWorkspaceContextService,
		@IFileService private readonly _fileService: IFileService,
	) { }

	async prepareToolInvocation(context: IToolInvocationPreparationContext, _token: CancellationToken): Promise<IPreparedToolInvocation | undefined> {
		const parsed = parseGrepSearchParams(context.parameters);
		const label = parsed.ok ? parsed.query : '?';
		return {
			invocationMessage: localize('coreAgent.grepSearch.invocation', 'Searching for "{0}"', label),
			pastTenseMessage: localize('coreAgent.grepSearch.pastTense', 'Searched for "{0}"', label),
		};
	}

	async invoke(invocation: IToolInvocation, _countTokens: CountTokensCallback, _progress: ToolProgress, token: CancellationToken): Promise<IToolResult> {
		const parsed = parseGrepSearchParams(invocation.parameters);
		if (!parsed.ok) {
			return createCoreAgentToolErrorResult(parsed.error);
		}

		const folders = this._workspaceContextService.getWorkspace().folders;
		if (folders.length === 0) {
			return createToolSimpleTextResult(localize('coreAgent.grepSearch.noWorkspace', 'No workspace folder is open.'));
		}

		const workingDirectory = invocation.context?.workingDirectory;
		let folderQueries = workingDirectory
			? [{ folder: workingDirectory }]
			: folders.map(folder => ({ folder: folder.uri }));
		let includePattern = parsed.include ? { [parsed.include]: true } : undefined;
		if (parsed.path) {
			try {
				const scoped = resolveCoreAgentToolPath(parsed.path, workingDirectory, this._workspaceContextService);
				let isDirectory = true;
				try {
					isDirectory = (await this._fileService.stat(scoped)).isDirectory;
				} catch {
					// Missing paths stay folder queries; the search service drops folders that do not exist.
				}
				folderQueries = [toGrepSearchFolderQuery(scoped, isDirectory)];
				if (!isDirectory) {
					includePattern = undefined;
				}
			} catch (err) {
				const message = err instanceof Error ? err.message : String(err);
				return createCoreAgentToolErrorResult(message);
			}
		}
		const excludePattern = parsed.exclude ? { [parsed.exclude]: true } : undefined;

		let searchResult: ISearchComplete;
		try {
			searchResult = await this._searchService.textSearch({
				type: QueryType.Text,
				contentPattern: {
					pattern: parsed.query,
					isRegExp: parsed.isRegexp,
				},
				folderQueries,
				includePattern,
				excludePattern,
				maxResults: parsed.maxResults ?? CORE_AGENT_GREP_MAX_MATCH_LINES,
				surroundingContext: parsed.surroundingContext,
			}, token);
		} catch (err) {
			const message = err instanceof Error ? err.message : String(err);
			return createCoreAgentToolErrorResult(localize('coreAgent.grepSearch.failed', 'Search failed: {0}', message));
		}

		const formatted = formatGrepSearchResults(searchResult, {
			maxMatchLines: CORE_AGENT_GREP_MAX_MATCH_LINES,
			maxOutputChars: CORE_AGENT_GREP_MAX_OUTPUT_CHARS,
			maxPreviewChars: CORE_AGENT_GREP_MAX_PREVIEW_CHARS,
			truncatedMessage: localize('coreAgent.grepSearch.truncated', '(truncated)'),
		});

		if (!formatted.text) {
			return createToolSimpleTextResult(localize('coreAgent.grepSearch.noResults', 'No matches found.'));
		}

		return createToolSimpleTextResult(formatted.text);
	}
}
