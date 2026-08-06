/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CancellationToken } from '../../../../../../base/common/cancellation.js';
import { URI } from '../../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { FileMatch, ISearchComplete, ISearchService, ITextQuery, OneLineRange, TextSearchMatch } from '../../../../../services/search/common/search.js';
import { IWorkspaceContextService, IWorkspaceFolder } from '../../../../../../platform/workspace/common/workspace.js';
import { IToolInvocation, IToolResultTextPart } from '../../../../chat/common/tools/languageModelToolsService.js';
import { CoreAgentGrepSearchTool, CoreAgentGrepSearchToolData, formatGrepSearchResults, parseGrepSearchParams } from '../../../common/tools/grepSearchTool.js';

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
		test('accepts query', () => {
			assert.deepStrictEqual(parseGrepSearchParams({ query: 'foo' }), { ok: true, query: 'foo', isRegexp: false });
		});

		test('accepts nested input.query', () => {
			assert.deepStrictEqual(parseGrepSearchParams({ input: { query: 'nested' } }), { ok: true, query: 'nested', isRegexp: false });
		});

		test('parses JSON string parameters', () => {
			assert.deepStrictEqual(parseGrepSearchParams('{"query":"abc"}'), { ok: true, query: 'abc', isRegexp: false });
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
		function createTool(searchImpl?: (query: ITextQuery) => ISearchComplete) {
			const folderUri = URI.file('/workspace');
			const folder = { uri: folderUri, name: 'workspace' } as IWorkspaceFolder;
			const workspaceService = {
				getWorkspace: () => ({ folders: [folder] }),
			} as IWorkspaceContextService;
			const searchService = {
				textSearch: async (query: ITextQuery) => searchImpl?.(query) ?? createSearchComplete([]),
			} as ISearchService;
			return new CoreAgentGrepSearchTool(searchService, workspaceService);
		}

		test('returns validation error instead of throwing for missing query', async () => {
			const tool = createTool();
			const result = await tool.invoke({ callId: '1', toolId: 'coreAgent_grepSearch', parameters: {} } as unknown as IToolInvocation, async () => 0, { report: () => { } }, CancellationToken.None);
			assert.ok(result.toolResultError);
			assert.match(getTextContent(result), /query/i);
		});

		test('searches with validated query', async () => {
			let capturedPattern: string | undefined;
			const tool = createTool(query => {
				capturedPattern = query.contentPattern?.pattern;
				return createSearchComplete(['found it']);
			});
			const result = await tool.invoke({
				callId: '1',
				toolId: 'coreAgent_grepSearch',
				parameters: { query: 'needle' },
			} as unknown as IToolInvocation, async () => 0, { report: () => { } }, CancellationToken.None);
			assert.strictEqual(capturedPattern, 'needle');
			assert.match(getTextContent(result), /found it/);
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
	});
});
