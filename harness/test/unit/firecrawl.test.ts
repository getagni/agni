/* Copyright (c) 2026 Agni. Licensed under the GNU Affero General Public License v3.0. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CancellationError, CancellationToken, CancellationTokenSource } from '../../src/contracts.js';
import { firecrawlFetch, firecrawlSearch } from '../../src/firecrawl.js';

test('Firecrawl search uses the v2 API without a key and bounds results', async () => {
	let requested: URL | undefined;
	let requestBody: Record<string, unknown> | undefined;
	const fetcher = (async (url: URL, init: RequestInit) => {
		requested = url;
		requestBody = JSON.parse(String(init.body));
		assert.equal((init.headers as Record<string, string>).authorization, undefined);
		return Response.json({ success: true, data: { web: [
			{ title: 'First', url: 'https://example.org/one', description: 'A source' },
			{ title: 'Unsafe', url: 'javascript:alert(1)', description: 'Ignore' },
		] } });
	}) as typeof fetch;
	const result = JSON.parse(await firecrawlSearch('latest updates', 2, CancellationToken.None, { fetcher }));
	assert.equal(requested?.href, 'https://api.firecrawl.dev/v2/search');
	assert.deepEqual(requestBody, { query: 'latest updates', limit: 2 });
	assert.deepEqual(result.results, [{ title: 'First', url: 'https://example.org/one', snippet: 'A source' }]);
});

test('Firecrawl scrape returns bounded markdown and protects API keys', async () => {
	const fetcher = (async (url: URL, init: RequestInit) => {
		assert.equal(url.href, 'https://firecrawl.example/v2/scrape');
		assert.equal((init.headers as Record<string, string>).authorization, 'Bearer secret');
		assert.deepEqual(JSON.parse(String(init.body)), { url: 'https://example.org/page', formats: ['markdown'], onlyMainContent: true });
		return Response.json({ success: true, data: { markdown: 'x'.repeat(40000), metadata: { title: 'Page', sourceURL: 'https://example.org/page' } } });
	}) as typeof fetch;
	const output = JSON.parse(await firecrawlFetch('https://example.org/page', CancellationToken.None, { apiUrl: 'https://firecrawl.example', apiKey: 'secret', fetcher }));
	assert.equal(output.title, 'Page');
	assert.equal(output.markdown.length, 30000);
	await assert.rejects(firecrawlFetch('http://localhost/admin', CancellationToken.None, { fetcher }), /public hostname/);
	await assert.rejects(firecrawlSearch('test', 1, CancellationToken.None, { apiUrl: 'http://firecrawl.example', apiKey: 'secret', fetcher }), /Use HTTPS/);
});

test('Firecrawl requests stop when cancelled', async () => {
	const source = new CancellationTokenSource();
	const fetcher = ((_url: URL, init: RequestInit) => new Promise<Response>((_resolve, reject) => {
		init.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
	})) as typeof fetch;
	const request = firecrawlSearch('test', 1, source.token, { fetcher });
	source.cancel();
	await assert.rejects(request, CancellationError);
});

test('Firecrawl explains when hosted search requires a key', async () => {
	const fetcher = (async () => new Response(null, { status: 403 })) as typeof fetch;
	await assert.rejects(firecrawlSearch('test', 1, CancellationToken.None, { fetcher }), /FIRECRAWL_API_KEY/);
});
