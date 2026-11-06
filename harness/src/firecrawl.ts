/* Copyright (c) 2026 Agni. Licensed under the GNU Affero General Public License v3.0. */
import { CancellationError, type CancellationToken } from './contracts.js';
import { isIP } from 'node:net';

export interface FirecrawlOptions {
	readonly apiUrl?: string;
	readonly apiKey?: string;
	readonly fetcher?: typeof fetch;
}

function endpoint(path: 'search' | 'scrape', options: FirecrawlOptions): URL {
	const base = new URL(options.apiUrl || 'https://api.firecrawl.dev');
	if (!['http:', 'https:'].includes(base.protocol) || base.username || base.password) { throw new Error('FIRECRAWL_API_URL must be an HTTP(S) URL without credentials.'); }
	if (options.apiKey && base.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(base.hostname)) {
		throw new Error('Use HTTPS for Firecrawl endpoints that require an API key.');
	}
	return new URL(`/v2/${path}`, base);
}

function safeUrl(value: unknown): string | undefined {
	if (typeof value !== 'string') { return undefined; }
	try {
		const url = new URL(value);
		return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password ? url.href : undefined;
	} catch { return undefined; }
}

function short(value: unknown, limit: number): string {
	return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, limit) : '';
}

async function request(path: 'search' | 'scrape', body: Record<string, unknown>, token: CancellationToken, options: FirecrawlOptions): Promise<Record<string, unknown>> {
	if (token.isCancellationRequested) { throw new CancellationError(); }
	const controller = new AbortController();
	const subscription = token.onCancellationRequested(() => controller.abort());
	let timedOut = false;
	const timeout = path === 'search' ? 30000 : 45000;
	const timer = setTimeout(() => { timedOut = true; controller.abort(); }, timeout);
	try {
		const headers: Record<string, string> = { accept: 'application/json', 'content-type': 'application/json' };
		if (options.apiKey) { headers.authorization = `Bearer ${options.apiKey}`; }
		const response = await (options.fetcher || fetch)(endpoint(path, options), {
			method: 'POST', headers, body: JSON.stringify(body), signal: controller.signal,
		});
		if (!response.ok) {
			const hint = response.status === 429 ? ' (rate limit reached; set FIRECRAWL_API_KEY for higher limits)'
				: response.status === 401 || response.status === 403 ? ' (set FIRECRAWL_API_KEY or check your self-hosted endpoint)' : '';
			throw new Error(`Firecrawl ${path} returned HTTP ${response.status}${hint}.`);
		}
		const payload: unknown = await response.json();
		if (!payload || typeof payload !== 'object' || Array.isArray(payload)) { throw new Error(`Firecrawl ${path} returned invalid JSON.`); }
		const data = payload as Record<string, unknown>;
		if (data.success === false) { throw new Error(`Firecrawl ${path} reported failure.`); }
		return data;
	} catch (error) {
		if (token.isCancellationRequested) { throw new CancellationError(); }
		if (timedOut) { throw new Error(`Firecrawl ${path} timed out after ${timeout / 1000} seconds.`); }
		throw error;
	} finally {
		clearTimeout(timer);
		subscription.dispose();
	}
}

export async function firecrawlSearch(query: string, limit: number, token: CancellationToken, options: FirecrawlOptions = { apiUrl: process.env.FIRECRAWL_API_URL, apiKey: process.env.FIRECRAWL_API_KEY }): Promise<string> {
	const payload = await request('search', { query, limit }, token, options);
	const data = payload.data;
	if (!data || typeof data !== 'object' || !Array.isArray((data as { web?: unknown }).web)) { throw new Error('Firecrawl search response has no web results.'); }
	const results = (data as { web: unknown[] }).web.slice(0, limit).flatMap(item => {
		if (!item || typeof item !== 'object') { return []; }
		const result = item as { title?: unknown; url?: unknown; description?: unknown };
		const url = safeUrl(result.url);
		return url ? [{ title: short(result.title, 200), url, snippet: short(result.description, 500) }] : [];
	});
	return JSON.stringify({ provider: 'firecrawl', query, results });
}

export async function firecrawlFetch(urlInput: unknown, token: CancellationToken, options: FirecrawlOptions = { apiUrl: process.env.FIRECRAWL_API_URL, apiKey: process.env.FIRECRAWL_API_KEY }): Promise<string> {
	const url = safeUrl(urlInput);
	if (!url) { throw new Error('url must be an HTTP(S) URL without credentials.'); }
	const host = new URL(url).hostname.toLowerCase();
	if (isIP(host.replace(/^\[|\]$/g, '')) || host === 'localhost' || ['.localhost', '.local', '.internal'].some(suffix => host.endsWith(suffix))) {
		throw new Error('web_fetch only accepts public hostname URLs.');
	}
	const payload = await request('scrape', { url, formats: ['markdown'], onlyMainContent: true }, token, options);
	const data = payload.data;
	if (!data || typeof data !== 'object' || Array.isArray(data)) { throw new Error('Firecrawl scrape response has no page data.'); }
	const page = data as { markdown?: unknown; metadata?: { title?: unknown; sourceURL?: unknown } };
	if (typeof page.markdown !== 'string') { throw new Error('Firecrawl scrape response has no markdown.'); }
	return JSON.stringify({ provider: 'firecrawl', url: safeUrl(page.metadata?.sourceURL) || url, title: short(page.metadata?.title, 200), markdown: page.markdown.slice(0, 30000) });
}
