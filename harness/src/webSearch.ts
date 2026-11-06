/* Copyright (c) 2026 Agni. Licensed under the GNU Affero General Public License v3.0. */
import { CancellationError, type CancellationToken } from './contracts.js';
import { firecrawlSearch } from './firecrawl.js';

type SearchProvider = 'firecrawl' | 'wikipedia' | 'searxng';
interface SearchResult { title: string; url: string; snippet: string }

function text(value: unknown, maxLength: number): string {
	if (typeof value !== 'string') { return ''; }
	return value.replace(/<[^>]*>/g, ' ').replace(/&(?:amp|lt|gt|quot|#39);/g, entity => ({ '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'" })[entity] ?? entity)
		.replace(/\s+/g, ' ').trim().slice(0, maxLength);
}

function resultUrl(value: unknown): string | undefined {
	if (typeof value !== 'string') { return undefined; }
	try {
		const url = new URL(value);
		return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : undefined;
	} catch { return undefined; }
}

function searxngEndpoint(configured: string | undefined): URL {
	if (!configured) { throw new Error('Set CORE_AGENT_SEARXNG_URL to a SearXNG instance with JSON search enabled.'); }
	const base = new URL(configured);
	if (!['http:', 'https:'].includes(base.protocol) || base.username || base.password) { throw new Error('CORE_AGENT_SEARXNG_URL must be an HTTP(S) URL without credentials.'); }
	return new URL('search', base.href.endsWith('/') ? base : `${base.href}/`);
}

export async function searchWeb(queryInput: unknown, providerInput: unknown, maxResultsInput: unknown, token: CancellationToken, configuredSearxngUrl = process.env.CORE_AGENT_SEARXNG_URL, fetcher: typeof fetch = fetch): Promise<string> {
	if (typeof queryInput !== 'string' || !queryInput.trim()) { throw new Error('query is required'); }
	const query = queryInput.trim().slice(0, 300);
	const provider: SearchProvider = providerInput === undefined ? 'firecrawl'
		: providerInput === 'firecrawl' || providerInput === 'wikipedia' || providerInput === 'searxng' ? providerInput : (() => { throw new Error('provider must be firecrawl, wikipedia, or searxng'); })();
	const maxResults = typeof maxResultsInput === 'number' && Number.isFinite(maxResultsInput) ? Math.min(10, Math.max(1, Math.floor(maxResultsInput))) : 5;
	if (provider === 'firecrawl') { return firecrawlSearch(query, maxResults, token, { apiUrl: process.env.FIRECRAWL_API_URL, apiKey: process.env.FIRECRAWL_API_KEY, fetcher }); }
	const url = provider === 'searxng' ? searxngEndpoint(configuredSearxngUrl) : new URL('https://en.wikipedia.org/w/api.php');
	if (provider === 'searxng') {
		url.searchParams.set('q', query);
		url.searchParams.set('format', 'json');
	} else {
		url.searchParams.set('action', 'query');
		url.searchParams.set('list', 'search');
		url.searchParams.set('srsearch', query);
		url.searchParams.set('srlimit', String(maxResults));
		url.searchParams.set('format', 'json');
	}
	if (token.isCancellationRequested) { throw new CancellationError(); }
	const controller = new AbortController();
	const subscription = token.onCancellationRequested(() => controller.abort());
	let timedOut = false;
	const timer = setTimeout(() => { timedOut = true; controller.abort(); }, 12000);
	try {
		const response = await fetcher(url, { headers: { accept: 'application/json', 'user-agent': 'Agni/0.1 (https://github.com/annanay25/vscode)' }, signal: controller.signal });
		if (!response.ok) { throw new Error(`${provider} search returned HTTP ${response.status}${provider === 'searxng' && response.status === 403 ? ' (enable JSON format in SearXNG)' : ''}.`); }
		const payload: unknown = await response.json();
		if (!payload || typeof payload !== 'object') { throw new Error(`${provider} returned invalid JSON.`); }
		let results: SearchResult[];
		if (provider === 'searxng') {
			const items = (payload as { results?: unknown }).results;
			if (!Array.isArray(items)) { throw new Error('SearXNG response has no results array.'); }
			results = items.slice(0, maxResults).flatMap((item: unknown) => {
				if (!item || typeof item !== 'object') { return []; }
				const value = item as { title?: unknown; url?: unknown; content?: unknown };
				const url = resultUrl(value.url);
				return url ? [{ title: text(value.title, 200), url, snippet: text(value.content, 500) }] : [];
			});
		} else {
			const items = (payload as { query?: { search?: unknown } }).query?.search;
			if (!Array.isArray(items)) { throw new Error('Wikipedia response has no search results.'); }
			results = items.slice(0, maxResults).flatMap((item: unknown) => {
				if (!item || typeof item !== 'object') { return []; }
				const value = item as { title?: unknown; pageid?: unknown; snippet?: unknown };
				return Number.isSafeInteger(value.pageid) && Number(value.pageid) > 0
					? [{ title: text(value.title, 200), url: `https://en.wikipedia.org/?curid=${value.pageid}`, snippet: text(value.snippet, 500) }] : [];
			});
		}
		if (token.isCancellationRequested) { throw new CancellationError(); }
		return JSON.stringify({ provider, query, results });
	} catch (error) {
		if (token.isCancellationRequested) { throw new CancellationError(); }
		if (timedOut) { throw new Error(`${provider} search timed out after 12 seconds.`); }
		throw error;
	} finally {
		clearTimeout(timer);
		subscription.dispose();
	}
}
