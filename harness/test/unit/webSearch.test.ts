/* Copyright (c) 2026 Agni. Licensed under the GNU Affero General Public License v3.0. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CancellationError, CancellationToken, CancellationTokenSource } from '../../src/contracts.js';
import { searchWeb } from '../../src/webSearch.js';

test('Wikipedia search works without configuration and returns source URLs', async () => {
	let requested: URL | undefined;
	const fetcher = (async (url: URL) => {
		requested = url;
		return Response.json({ query: { search: [{ title: 'Core Agent', pageid: 42, snippet: 'A <span class="searchmatch">useful</span> result &amp; source.' }] } });
	}) as typeof fetch;
	const output = JSON.parse(await searchWeb('core agent', 'wikipedia', 5, CancellationToken.None, undefined, fetcher));
	assert.equal(requested?.host, 'en.wikipedia.org');
	assert.equal(requested?.searchParams.get('srsearch'), 'core agent');
	assert.equal(output.provider, 'wikipedia');
	assert.deepEqual(output.results, [{ title: 'Core Agent', url: 'https://en.wikipedia.org/?curid=42', snippet: 'A useful result & source.' }]);
});

test('SearXNG search uses configured JSON API and filters unsafe result URLs', async () => {
	let requested: URL | undefined;
	const fetcher = (async (url: URL) => {
		requested = url;
		return Response.json({ results: [
			{ title: 'Source', url: 'https://example.org/page', content: 'An <b>external</b> result.' },
			{ title: 'Unsafe', url: 'javascript:alert(1)', content: 'Ignore' },
		] });
	}) as typeof fetch;
	const output = JSON.parse(await searchWeb('latest release', 'searxng', 2, CancellationToken.None, 'http://127.0.0.1:8888/', fetcher));
	assert.equal(requested?.href, 'http://127.0.0.1:8888/search?q=latest+release&format=json');
	assert.deepEqual(output.results, [{ title: 'Source', url: 'https://example.org/page', snippet: 'An external result.' }]);
	await assert.rejects(searchWeb('test', 'searxng', 1, CancellationToken.None, '', fetcher), /CORE_AGENT_SEARXNG_URL/);
});

test('web search stops when cancelled', async () => {
	const source = new CancellationTokenSource();
	const fetcher = ((_url: URL, options: RequestInit) => new Promise<Response>((_resolve, reject) => {
		options.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
	})) as typeof fetch;
	const request = searchWeb('test', 'wikipedia', 1, source.token, '', fetcher);
	source.cancel();
	await assert.rejects(request, CancellationError);
});
