/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CancellationToken } from '../../../../../../base/common/cancellation.js';
import { URI } from '../../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { IFileService, IFileStat } from '../../../../../../platform/files/common/files.js';
import { FileMatch, ISearchComplete, ISearchService, ITextQuery, OneLineRange, TextSearchMatch } from '../../../../../services/search/common/search.js';
import { IWorkspaceContextService, IWorkspaceFolder } from '../../../../../../platform/workspace/common/workspace.js';
import { IToolInvocation, IToolResultTextPart } from '../../../../chat/common/tools/languageModelToolsService.js';
import { CoreAgentGrepSearchTool, CoreAgentGrepSearchToolData, formatGrepSearchResults, parseGrepSearchParams, toGrepSearchFolderQuery } from '../../../common/tools/grepSearchTool.js';

function getTextContent(result: { content: readonly { kind: string; value?: unknown }[] }): string {
	const part = result.content.find((p): p is IToolResultTextPart => p.kind === 'text');
	return part?.value ?? '';
}

function createSearchComplete(lines: string[], limitHit = false): ISearchComplete {
	const resource = URI.file('/workspace/src/example.ts');
	const fileMatch = new FileMatch(resource);
	fileMatch.results = lines.map((previewText, index) =>
		new TextSearchMatch(previewText, new OneLineRange(index, 0, previewText.length))
	);
	return { results: [fileMatch], messages: [], limitHit };
}

suite('CoreAgent grepSearchTool', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('tool data is visible in chat with collapsible input/output', () => {
		assert.strictEqual(CoreAgentGrepSearchToolData.alwaysDisplayInputOutput, true);
	});

	suite('parseGrepSearchParams', () => {
		test('defaults to literal search', () => {
			assert.deepStrictEqual(parseGrepSearchParams({ query: 'foo' }), { ok: true, query: 'foo', isRegexp: false, path: undefined, include: undefined, exclude: undefined, maxResults: undefined, surroundingContext: undefined });
		});

		test('accepts nested input.query', () => {
			assert.deepStrictEqual(parseGrepSearchParams({ input: { query: 'nested' } }), { ok: true, query: 'nested', isRegexp: false, path: undefined, include: undefined, exclude: undefined, maxResults: undefined, surroundingContext: undefined });
		});

		test('parses JSON string parameters', () => {
			assert.deepStrictEqual(parseGrepSearchParams('{"query":"abc"}'), { ok: true, query: 'abc', isRegexp: false, path: undefined, include: undefined, exclude: undefined, maxResults: undefined, surroundingContext: undefined });
		});

		test('opts out of regex with isRegexp false', () => {
			assert.deepStrictEqual(parseGrepSearchParams({ query: 'foo.bar', isRegexp: false }), { ok: true, query: 'foo.bar', isRegexp: false, path: undefined, include: undefined, exclude: undefined, maxResults: undefined, surroundingContext: undefined });
		});

		test('accepts isRegExp alias for literal search', () => {
			assert.deepStrictEqual(parseGrepSearchParams({ query: 'foo', isRegExp: false }), { ok: true, query: 'foo', isRegexp: false, path: undefined, include: undefined, exclude: undefined, maxResults: undefined, surroundingContext: undefined });
		});

		test('accepts regex alias for literal search', () => {
			assert.deepStrictEqual(parseGrepSearchParams({ query: 'foo', regex: false }), { ok: true, query: 'foo', isRegexp: false, path: undefined, include: undefined, exclude: undefined, maxResults: undefined, surroundingContext: undefined });
		});

		test('accepts regexp alias for literal search', () => {
			assert.deepStrictEqual(parseGrepSearchParams({ query: 'foo', regexp: false }), { ok: true, query: 'foo', isRegexp: false, path: undefined, include: undefined, exclude: undefined, maxResults: undefined, surroundingContext: undefined });
		});

		test('keeps regex when explicitly enabled', () => {
			assert.deepStrictEqual(parseGrepSearchParams({ query: 'foo.*', isRegexp: true }), { ok: true, query: 'foo.*', isRegexp: true, path: undefined, include: undefined, exclude: undefined, maxResults: undefined, surroundingContext: undefined });
		});

		test('rejects empty parameters', () => {
			const parsed = parseGrepSearchParams({});
			assert.strictEqual(parsed.ok, false);
			if (!parsed.ok) {
				assert.match(parsed.error, /query/i);
				assert.match(parsed.error, /grep_search\(/);
			}
		});

		test('rejects blank query', () => {
			const parsed = parseGrepSearchParams({ query: '   ' });
			assert.strictEqual(parsed.ok, false);
		});
	});

	suite('formatGrepSearchResults', () => {
		test('formats matches with file path and line number', () => {
			const formatted = formatGrepSearchResults(createSearchComplete(['const answer = 42;']), {
				maxMatchLines: 10,
				maxOutputChars: 10_000,
				maxPreviewChars: 500,
				truncatedMessage: '(truncated)',
			});
			assert.match(formatted.text, /example\.ts:1: const answer = 42;/);
			assert.strictEqual(formatted.truncated, false);
		});

		test('truncates when output exceeds character limit', () => {
			const lines = Array.from({ length: 20 }, (_, i) => `match line ${i} `.repeat(20));
			const formatted = formatGrepSearchResults(createSearchComplete(lines, true), {
				maxMatchLines: 100,
				maxOutputChars: 200,
				maxPreviewChars: 500,
				truncatedMessage: '(truncated)',
			});
			assert.ok(formatted.truncated);
			assert.match(formatted.text, /\(truncated\)/);
		});

		test('truncates long preview text per match', () => {
			const formatted = formatGrepSearchResults(createSearchComplete(['x'.repeat(1000)]), {
				maxMatchLines: 10,
				maxOutputChars: 10_000,
				maxPreviewChars: 40,
				truncatedMessage: '(truncated)',
			});
			assert.ok(formatted.text.includes('…'));
		});
	});

	suite('CoreAgentGrepSearchTool.invoke', () => {
		function createTool(searchImpl?: (query: ITextQuery) => ISearchComplete, isDirectory = true) {
			const folderUri = URI.file('/workspace');
			const folder = { uri: folderUri, name: 'workspace' } as IWorkspaceFolder;
			const workspaceService = {
				getWorkspace: () => ({ folders: [folder] }),
			} as IWorkspaceContextService;
			const searchService = {
				textSearch: async (query: ITextQuery) => searchImpl?.(query) ?? createSearchComplete([]),
			} as ISearchService;
			const fileService = {
				async stat() {
					return { isDirectory } as IFileStat;
				},
			} as unknown as IFileService;
			return new CoreAgentGrepSearchTool(searchService, workspaceService, fileService);
		}

		test('returns validation error instead of throwing for missing query', async () => {
			const tool = createTool();
			const result = await tool.invoke({ callId: '1', toolId: 'coreAgent_grepSearch', parameters: {} } as unknown as IToolInvocation, async () => 0, { report: () => { } }, CancellationToken.None);
			assert.ok(result.toolResultError);
			assert.match(getTextContent(result), /query/i);
		});

		test('searches literally by default', async () => {
			let capturedPattern: string | undefined;
			let capturedIsRegExp: boolean | undefined;
			const tool = createTool(query => {
				capturedPattern = query.contentPattern?.pattern;
				capturedIsRegExp = query.contentPattern?.isRegExp;
				return createSearchComplete(['found it']);
			});
			const result = await tool.invoke({
				callId: '1',
				toolId: 'coreAgent_grepSearch',
				parameters: { query: 'needle' },
			} as unknown as IToolInvocation, async () => 0, { report: () => { } }, CancellationToken.None);
			assert.strictEqual(capturedPattern, 'needle');
			assert.strictEqual(capturedIsRegExp, false);
			assert.match(getTextContent(result), /found it/);
		});

		test('searches literally when isRegexp is false', async () => {
			let capturedIsRegExp: boolean | undefined;
			const tool = createTool(query => {
				capturedIsRegExp = query.contentPattern?.isRegExp;
				return createSearchComplete(['found it']);
			});
			await tool.invoke({
				callId: '1',
				toolId: 'coreAgent_grepSearch',
				parameters: { query: 'foo.bar', isRegexp: false },
			} as unknown as IToolInvocation, async () => 0, { report: () => { } }, CancellationToken.None);
			assert.strictEqual(capturedIsRegExp, false);
		});

		test('returns search service errors as tool results', async () => {
			const tool = createTool(() => { throw new Error('boom'); });
			const result = await tool.invoke({
				callId: '1',
				toolId: 'coreAgent_grepSearch',
				parameters: { query: 'x' },
			} as unknown as IToolInvocation, async () => 0, { report: () => { } }, CancellationToken.None);
			assert.ok(result.toolResultError);
			assert.match(getTextContent(result), /boom/);
		});

		test('searches a file path using the parent folder so ripgrep cwd is a directory', async () => {
			let captured: ITextQuery | undefined;
			const tool = createTool(query => {
				captured = query;
				return createSearchComplete(['found it']);
			}, false);
			const result = await tool.invoke({
				callId: '1',
				toolId: 'coreAgent_grepSearch',
				parameters: {
					query: 'IChatWidget|implements|attachmentModel',
					isRegexp: true,
					path: 'src/vs/sessions/contrib/chat/browser/newChatWidget.ts',
				},
			} as unknown as IToolInvocation, async () => 0, { report: () => { } }, CancellationToken.None);
			assert.ok(!result.toolResultError);
			assert.strictEqual(captured?.folderQueries[0].folder.fsPath, '/workspace/src/vs/sessions/contrib/chat/browser');
			assert.deepStrictEqual(captured?.folderQueries[0].includePattern, { 'newChatWidget.ts': true });
		});

		test('searches a directory path as a folder', async () => {
			let captured: ITextQuery | undefined;
			const tool = createTool(query => {
				captured = query;
				return createSearchComplete(['found it']);
			}, true);
			await tool.invoke({
				callId: '1',
				toolId: 'coreAgent_grepSearch',
				parameters: { query: 'needle', path: 'src' },
			} as unknown as IToolInvocation, async () => 0, { report: () => { } }, CancellationToken.None);
			assert.strictEqual(captured?.folderQueries[0].folder.fsPath, '/workspace/src');
			assert.strictEqual(captured?.folderQueries[0].includePattern, undefined);
		});
	});

	suite('toGrepSearchFolderQuery', () => {
		test('escapes glob characters in file names', () => {
			const query = toGrepSearchFolderQuery(URI.file('/workspace/src/file[0].ts'), false);
			assert.strictEqual(query.folder.fsPath, '/workspace/src');
			assert.deepStrictEqual(query.includePattern, { 'file[[]0[]].ts': true });
		});
	});
});
