/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { localize } from '../../../../../nls.js';
import { ISearchComplete, ISearchService, QueryType, resultIsMatch } from '../../../../services/search/common/search.js';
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
	modelDescription: 'Search file contents by regex (default) or plain text. Use instead of running grep/rg in terminal. REQUIRED: non-empty "query". Example: grep_search({"query":"authentication"})',
	source: ToolDataSource.Internal,
	alwaysDisplayInputOutput: true,
	inputSchema: {
		type: 'object',
		required: ['query'],
		properties: {
			query: { type: 'string', description: 'Text or regex pattern to search for. Always required — never call with {}.' },
			isRegexp: { type: 'boolean', description: 'Set to false for literal text search. Defaults to true (regex).' },
		},
	},
};

export type ParsedGrepSearchParams =
	| { ok: true; query: string; isRegexp: boolean }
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

	const isRegexp = params.isRegexp === false
		|| params.isRegExp === false
		|| params.regex === false
		|| params.regexp === false
		? false
		: true;

	return { ok: true, query, isRegexp };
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

export class CoreAgentGrepSearchTool implements IToolImpl {

	constructor(
		@ISearchService private readonly _searchService: ISearchService,
		@IWorkspaceContextService private readonly _workspaceContextService: IWorkspaceContextService,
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
		const folderQueries = workingDirectory
			? [{ folder: workingDirectory }]
			: folders.map(folder => ({ folder: folder.uri }));

		let searchResult: ISearchComplete;
		try {
			searchResult = await this._searchService.textSearch({
				type: QueryType.Text,
				contentPattern: {
					pattern: parsed.query,
					isRegExp: parsed.isRegexp,
				},
				folderQueries,
				maxResults: CORE_AGENT_GREP_MAX_MATCH_LINES,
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
