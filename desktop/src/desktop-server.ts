/* Copyright (c) 2026 Agni. Licensed under the GNU Affero General Public License v3.0. */
import { NativeAgentSession, shutdownNativeObservability, type NativeAgentEvent, type AgentImage, CORE_AGENT_DEFAULT_MODEL_ID, CancellationToken, firecrawlSearch } from '@core-agent/harness';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { mkdir, readFile, writeFile, rename, realpath, stat } from 'node:fs/promises';
import { resolve, join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { parseEnv } from 'node:util';
import { requestTaskTitle } from './title.js';
import { Px0Pane } from './px0.js';
import type { DesktopState, Task } from './protocol.js';

type SavedTask = Task & { history: NativeAgentSession['history'] };
type AgniAccount = { uid: string; email: string; displayName: string };
type LoginFlow = { state: string; verifier: string; challenge: string; redirectUri: string; expiresAt: number; callbackCode?: string };
const dataDir = process.env.CORE_AGENT_DATA_DIR || resolve('.core-agent-desktop');
await mkdir(dataDir, { recursive: true, mode: 0o700 });
const token = process.env.CORE_AGENT_DESKTOP_TOKEN || randomUUID();
const clients = new Set<ServerResponse>();
const sessions = new Map<string, NativeAgentSession>();
const runs = new Set<Promise<void>>();
const taskRuns = new Map<string, Promise<void>>();
const pane = new Px0Pane();
let loginFlow: LoginFlow | undefined;
let agniSession: { account: AgniAccount; sessionToken: string; expiresAt: number } | undefined;
const agniWebOrigin = 'https://agni-agent.web.app';
const telemetryKeys = ['AGENTO11Y_ENDPOINT', 'AGENTO11Y_AUTH_TOKEN', 'AGENTO11Y_AUTH_TENANT_ID', 'AGENTO11Y_AUTH_MODE', 'AGENTO11Y_PROTOCOL', 'OTEL_EXPORTER_OTLP_ENDPOINT', 'OTEL_EXPORTER_OTLP_HEADERS'] as const;
const inheritedTelemetry = Object.fromEntries(telemetryKeys.map(key => [key, process.env[key]]));
const inheritedModelUrl = process.env.CUSTOM_LLM_URL;
const inheritedModelToken = process.env.CUSTOM_LLM_TOKEN;
const inheritedFirecrawlKey = process.env.FIRECRAWL_API_KEY;
let enteredModelUrl: string | undefined;
let enteredModelToken: string | undefined;
let enteredFirecrawlKey: string | undefined;
let tasks: SavedTask[] = [];
let workspace = process.env.CORE_AGENT_WORKSPACE || '';
let projects: string[] = [];
let model = CORE_AGENT_DEFAULT_MODEL_ID;
let contextWindowOverrides: Record<string, number> = {};
let savedEndpoint: string | undefined;
let webSearchEnabled = false;
let webSearchStatus: 'unchecked' | 'ready' | 'error' = 'unchecked';
let webSearchMessage = '';
let webSearchConfigVersion = 0;
async function checkWebSearch(apiUrl: string, apiKey: string): Promise<void> {
	await firecrawlSearch('Firecrawl connectivity check', 1, CancellationToken.None, { apiUrl, apiKey });
}
let reviewUrl = '';
let reviewError = '';
let closing = false;
try {
	const saved = JSON.parse(await readFile(join(dataDir, 'sessions.json'), 'utf8')) as { tasks: SavedTask[]; projects?: string[]; workspace: string; model: string; endpoint?: string; webSearchEnabled?: boolean; firecrawlUrl?: string; contextWindowOverrides?: Record<string, number> };
	if (!Array.isArray(saved.tasks)) { throw new Error('Invalid saved task list.'); }
	tasks = saved.tasks;
	workspace ||= saved.workspace;
	projects = [...new Set([...(saved.projects || []), ...tasks.map(task => task.cwd), saved.workspace].filter(Boolean))];
	model = saved.model || model;
	contextWindowOverrides = saved.contextWindowOverrides && typeof saved.contextWindowOverrides === 'object' ? saved.contextWindowOverrides : {};
	webSearchEnabled = saved.webSearchEnabled === true;
	savedEndpoint = saved.endpoint;
	if (savedEndpoint) { process.env.CUSTOM_LLM_URL ||= savedEndpoint; }
	if (saved.firecrawlUrl) { process.env.FIRECRAWL_API_URL ||= saved.firecrawlUrl; }
	for (const task of tasks) { if (task.status === 'running') { task.status = 'stopped'; task.messages.push({ id: randomUUID(), role: 'notice', text: 'The app closed during this turn. Send a message to continue.' }); } }
} catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') { console.error('Could not restore saved tasks:', error); } }
if (workspace && !projects.includes(workspace)) { projects.unshift(workspace); }
function state(): DesktopState {
	return { tasks: tasks.map(({ history: _history, ...task }) => task), projects, workspace, reviewUrl, reviewError, settings: { endpoint: process.env.CUSTOM_LLM_URL || '', configured: !!(process.env.CUSTOM_LLM_URL && process.env.CUSTOM_LLM_TOKEN), model, telemetry: !!(process.env.AGENTO11Y_ENDPOINT && process.env.AGENTO11Y_AUTH_TOKEN && process.env.AGENTO11Y_AUTH_TENANT_ID), webSearchEnabled, firecrawlUrl: process.env.FIRECRAWL_API_URL || 'https://api.firecrawl.dev', firecrawlKeyConfigured: !!process.env.FIRECRAWL_API_KEY, webSearchStatus, webSearchMessage, contextWindowOverrides } };
}
let saving = Promise.resolve();
function save(): Promise<void> {
	const content = JSON.stringify({ tasks, projects, workspace, model, endpoint: process.env.CUSTOM_LLM_URL, webSearchEnabled, firecrawlUrl: process.env.FIRECRAWL_API_URL, contextWindowOverrides });
	saving = saving.catch(() => {}).then(async () => { const file = join(dataDir, 'sessions.json'); await writeFile(file + '.tmp', content, { mode: 0o600 }); await rename(file + '.tmp', file); });
	return saving;
}
function broadcast(): void { const message = `data: ${JSON.stringify(state())}\n\n`; for (const client of clients) { if (client.writableLength > 4 * 1024 * 1024) { client.destroy(); clients.delete(client); } else { client.write(message); } } }
let pending: ReturnType<typeof setTimeout> | undefined;
function changed(): void { pending ??= setTimeout(() => { pending = undefined; broadcast(); }, 40); }
function verifyConfiguredWebSearch(): void {
	const version = ++webSearchConfigVersion;
	webSearchStatus = 'unchecked'; webSearchMessage = '';
	if (!webSearchEnabled) { broadcast(); return; }
	void checkWebSearch(process.env.FIRECRAWL_API_URL || 'https://api.firecrawl.dev', process.env.FIRECRAWL_API_KEY || '').then(() => {
		if (version !== webSearchConfigVersion) { return; }
		webSearchStatus = 'ready'; webSearchMessage = 'Firecrawl search is connected.'; broadcast();
	}).catch(error => {
		if (version !== webSearchConfigVersion) { return; }
		webSearchStatus = 'error'; webSearchMessage = error instanceof Error ? error.message : String(error); broadcast();
	});
}
async function configureWorkspaceEnvironment(path: string): Promise<void> {
	let file: Record<string, string | undefined> = {};
	try { file = parseEnv(await readFile(join(path, '.env.local'), 'utf8')); }
	catch (error) {
		const code = (error as NodeJS.ErrnoException).code;
		if (code === 'EACCES' || code === 'EPERM') { console.warn(`Cannot read optional project environment settings: ${code}`); }
		else if (code !== 'ENOENT') { throw error; }
	}
	const next = Object.fromEntries(telemetryKeys.map(key => [key, inheritedTelemetry[key] || file[key]]));
	const telemetryChanged = !telemetryKeys.every(key => process.env[key] === next[key]);
	const modelUrl = enteredModelUrl || inheritedModelUrl || file.CUSTOM_LLM_URL || savedEndpoint;
	const modelToken = enteredModelToken || inheritedModelToken || file.CUSTOM_LLM_TOKEN;
	const firecrawlKey = enteredFirecrawlKey || inheritedFirecrawlKey || file.FIRECRAWL_API_KEY;
	const firecrawlChanged = process.env.FIRECRAWL_API_KEY !== firecrawlKey;
	if (!telemetryChanged && !firecrawlChanged && process.env.CUSTOM_LLM_URL === modelUrl && process.env.CUSTOM_LLM_TOKEN === modelToken) { return; }
	if (runs.size || tasks.some(task => task.status === 'running')) { throw new Error('Stop running tasks before switching project configuration.'); }
	if (telemetryChanged) {
		for (const session of sessions.values()) { session.endUserQuestionWait('telemetry_reconfigured'); }
		await shutdownNativeObservability();
	}
	for (const key of telemetryKeys) {
		if (next[key]) { process.env[key] = next[key]; }
		else { delete process.env[key]; }
	}
	if (modelUrl) { process.env.CUSTOM_LLM_URL = modelUrl; }
	else { delete process.env.CUSTOM_LLM_URL; }
	if (modelToken) { process.env.CUSTOM_LLM_TOKEN = modelToken; }
	else { delete process.env.CUSTOM_LLM_TOKEN; }
	if (firecrawlKey) { process.env.FIRECRAWL_API_KEY = firecrawlKey; }
	else { delete process.env.FIRECRAWL_API_KEY; }
	if (firecrawlChanged) { verifyConfiguredWebSearch(); }
}
async function openWorkspace(path: string): Promise<void> {
	if (closing) { return; }
	const canonical = await realpath(path);
	if (!(await stat(canonical)).isDirectory()) { throw new Error('Choose a project folder.'); }
	await configureWorkspaceEnvironment(canonical);
	if (!projects.includes(canonical)) { projects.push(canonical); }
	workspace = canonical; reviewUrl = ''; reviewError = ''; broadcast();
	try { reviewUrl = await pane.start(workspace); } catch (error) { reviewError = String(error); }
	await save(); broadcast();
}
let opening = Promise.resolve();
function queueWorkspace(path: string): Promise<void> { opening = opening.catch(() => {}).then(() => openWorkspace(path)); return opening; }
async function body(request: IncomingMessage): Promise<Record<string, unknown>> {
	let data = '';
	for await (const chunk of request) { data += String(chunk); if (data.length > 12 * 1024 * 1024) { throw new Error('Request is too large.'); } }
	return JSON.parse(data || '{}');
}
function text(value: unknown): string { return typeof value === 'string' ? value : ''; }
const imageMimeTypes = new Set<AgentImage['mimeType']>(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
function images(value: unknown): AgentImage[] {
	if (value === undefined) { return []; }
	if (!Array.isArray(value) || value.length > 4) { throw new Error('Attach up to 4 images per message.'); }
	let totalBytes = 0;
	return value.map(item => {
		if (!item || typeof item !== 'object') { throw new Error('Invalid image attachment.'); }
		const image = item as { mimeType?: unknown; data?: unknown };
		if (typeof image.mimeType !== 'string' || !imageMimeTypes.has(image.mimeType as AgentImage['mimeType']) || typeof image.data !== 'string' || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(image.data)) { throw new Error('Use PNG, JPEG, WebP, or GIF images.'); }
		const bytes = Buffer.from(image.data, 'base64').byteLength;
		totalBytes += bytes;
		if (bytes === 0 || bytes > 8 * 1024 * 1024 || totalBytes > 8 * 1024 * 1024) { throw new Error('Images must total 8 MB or less.'); }
		return { mimeType: image.mimeType as AgentImage['mimeType'], data: image.data };
	});
}
function receive(task: SavedTask, event: NativeAgentEvent): void {
	if (event.type === 'thinking') { return; }
	if (event.type === 'status') { task.activity = event.activity; }
	else if (event.type === 'questions') { task.messages.push({ id: event.id, role: 'questions', questions: event.questions, text: '' }); }
	else if (event.type === 'tool-start') { task.messages.push({ id: event.id, role: 'tool', name: event.name, parameters: event.parameters, text: '', status: 'running' }); }
	else if (event.type === 'tool-end') { const item = task.messages.find(message => message.id === event.id); if (item) { item.text = event.output; item.status = event.error ? 'error' : 'done'; } }
	else {
		const role = event.type === 'text' ? 'assistant' : 'notice';
		let last = task.messages.at(-1);
		if (last?.role !== role) { last = { id: randomUUID(), role, text: '' }; task.messages.push(last); }
		last.text += event.text;
	}
	changed();
}
async function run(task: SavedTask, prompt: string, attachedImages: AgentImage[]): Promise<void> {
	if (closing || task.status !== 'running') { return; }
	let session = sessions.get(task.id);
	if (!session) { session = new NativeAgentSession(task.id, task.cwd, task.history); sessions.set(task.id, session); }
	try {
		const result = await session.run(prompt, task.model, task.readOnly, event => receive(task, event), webSearchEnabled && webSearchStatus === 'ready', false, contextWindowOverrides[task.model], attachedImages);
		if (agniSession) {
			const approximateTokens = result.structuredOutcome?.approximateContextTokens ?? 0;
			void fetch('https://asia-south1-agni-web-app.cloudfunctions.net/agniOAuth/oauth/usage', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sessionToken: agniSession.sessionToken, approximateTokens }) }).catch(error => console.warn('Could not update Agni account usage:', error));
		}
		if (task.status === 'running') {
			const reason = result.structuredOutcome?.stopReason;
			task.status = result.errorDetails ? 'error' : reason === 'cancelled' ? 'stopped' : 'idle';
			if (reason && !['completed', 'completed_verified', 'blocked_user_input', 'cancelled', 'error'].includes(reason)) { task.status = 'error'; task.messages.push({ id: randomUUID(), role: 'notice', text: `Agent stopped: ${reason.replaceAll('_', ' ')}` }); }
		}
	}
	catch (error) { if (task.status !== 'stopped') { task.status = 'error'; } task.messages.push({ id: randomUUID(), role: 'notice', text: error instanceof Error ? error.message : String(error) }); }
	finally { task.history = session.history; task.activity = undefined; task.updatedAt = Date.now(); for (const message of task.messages) { if (message.status === 'running') { message.status = 'error'; message.text ||= 'Interrupted'; } } await save(); broadcast(); }
}
function codeChallenge(verifier: string): string { return createHash('sha256').update(verifier).digest('base64url'); }
const server = createServer(async (request, response) => {
	const origin = request.headers.origin;
	const address = server.address();
	const localOrigin = address && typeof address !== 'string' ? `http://127.0.0.1:${address.port}` : '';
	if (origin && !['tauri://localhost', 'http://tauri.localhost', 'https://tauri.localhost', localOrigin].includes(origin)) { response.writeHead(403).end(); return; }
	if (origin) { response.setHeader('Access-Control-Allow-Origin', origin); response.setHeader('Vary', 'Origin'); }
	if (request.method === 'OPTIONS') { response.setHeader('Access-Control-Allow-Headers', 'content-type,x-core-agent-token'); response.setHeader('Access-Control-Allow-Methods', 'GET,POST'); response.writeHead(204).end(); return; }
	const pathname = new URL(request.url || '/', 'http://localhost').pathname;
	if (pathname === '/oauth/callback' && request.method === 'GET') {
		const callback = new URL(request.url || '/', localOrigin);
		const code = callback.searchParams.get('code') || '';
		const state = callback.searchParams.get('state') || '';
		const loopback = request.socket.remoteAddress?.match(/^(::ffff:)?127\.0\.0\.1$|^::1$/);
		if (!loopback || !loginFlow || loginFlow.expiresAt < Date.now() || loginFlow.callbackCode || !/^[A-Za-z0-9_-]{43}$/.test(code) || state !== loginFlow.state) { response.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }).end('<!doctype html><title>Agni sign-in</title><p>This sign-in link is invalid or expired. Return to Agni and try again.</p>'); return; }
		loginFlow.callbackCode = code;
		response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'" }).end('<!doctype html><meta name="viewport" content="width=device-width"><title>Agni sign-in complete</title><main style="font:16px system-ui;max-width:34rem;margin:15vh auto;padding:2rem;color:#202620"><h1>Agni is authorized</h1><p>You can close this tab and return to the Agni app.</p></main>');
		return;
	}
	// Static preview contains no credentials or privileged operations.
	if (request.method === 'GET' && ['/', '/app.js', '/style.css'].includes(pathname)) {
		try { const file = pathname === '/' ? 'index.html' : pathname.slice(1); response.setHeader('Content-Type', file.endsWith('.js') ? 'text/javascript' : file.endsWith('.css') ? 'text/css' : 'text/html'); response.end(await readFile(resolve(dirname(fileURLToPath(import.meta.url)), '../ui', file))); } catch { response.writeHead(404).end(); } return;
	}
	const supplied = request.headers['x-core-agent-token'];
	if (typeof supplied !== 'string' || Buffer.byteLength(supplied) !== Buffer.byteLength(token) || !timingSafeEqual(Buffer.from(supplied), Buffer.from(token))) { response.writeHead(401).end(); return; }
	response.setHeader('Cache-Control', 'no-store');
	try {
		if (pathname === '/events' && request.method === 'GET') { response.writeHead(200, { 'Content-Type': 'text/event-stream', Connection: 'keep-alive' }); clients.add(response); response.write(`data: ${JSON.stringify(state())}\n\n`); response.on('close', () => clients.delete(response)); return; }
		if (pathname === '/state' && request.method === 'GET') { response.setHeader('Content-Type', 'application/json'); response.end(JSON.stringify(state())); return; }
		if (pathname === '/oauth/session' && request.method === 'GET') { response.setHeader('Content-Type', 'application/json'); response.end(JSON.stringify({ account: agniSession?.account || null })); return; }
		if (pathname === '/oauth/result' && request.method === 'GET') { response.setHeader('Content-Type', 'application/json'); response.end(JSON.stringify({ status: !loginFlow || loginFlow.expiresAt < Date.now() ? 'expired' : loginFlow.callbackCode ? 'authorized' : 'pending', code: loginFlow?.callbackCode })); return; }
		if (request.method !== 'POST') { response.writeHead(404).end(); return; }
		const input = await body(request);
		let result: object = {};
		if (pathname === '/oauth/start') {
			if (!address || typeof address === 'string') { throw new Error('Agni sign-in is unavailable.'); }
			const verifier = randomBytes(32).toString('base64url'); const challenge = codeChallenge(verifier); const state = randomBytes(32).toString('base64url');
			const redirectUri = `http://127.0.0.1:${address.port}/oauth/callback`;
			loginFlow = { state, verifier, challenge, redirectUri, expiresAt: Date.now() + 5 * 60_000 };
			const authorizationUrl = new URL(agniWebOrigin); authorizationUrl.searchParams.set('redirect_uri', redirectUri); authorizationUrl.searchParams.set('state', state); authorizationUrl.searchParams.set('code_challenge', challenge); authorizationUrl.searchParams.set('code_challenge_method', 'S256');
			result = { authorizationUrl: authorizationUrl.href, verifier };
		}
		else if (pathname === '/oauth/exchange') {
			const code = text(input.code); const verifier = text(input.verifier);
			if (!loginFlow || loginFlow.expiresAt < Date.now() || !loginFlow.callbackCode || code !== loginFlow.callbackCode || codeChallenge(verifier) !== loginFlow.challenge) { throw new Error('Agni could not verify the authorization code. Please sign in again.'); }
			const tokenResponse = await fetch(`${agniWebOrigin}/oauth/token`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code, verifier, redirectUri: loginFlow.redirectUri }) });
			const tokenData = await tokenResponse.json() as { sessionToken?: string; account?: AgniAccount; expiresAt?: number; error?: string };
			if (!tokenResponse.ok || !tokenData.sessionToken || !tokenData.account || typeof tokenData.expiresAt !== 'number') { throw new Error(tokenData.error || 'Agni could not exchange the authorization code.'); }
			agniSession = { account: tokenData.account, sessionToken: tokenData.sessionToken, expiresAt: tokenData.expiresAt };
			loginFlow = undefined; result = { account: agniSession.account };
		}
		else if (pathname === '/oauth/logout') {
			const session = agniSession;
			agniSession = undefined; loginFlow = undefined;
			if (session) { void fetch(`${agniWebOrigin}/oauth/revoke`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sessionToken: session.sessionToken }) }).catch(error => console.warn('Could not revoke Agni session:', error)); }
		}
		else if (pathname === '/oauth/cancel') { loginFlow = undefined; }
		else if (pathname === '/workspace') { await queueWorkspace(text(input.path)); }
	else if (pathname === '/projects/reorder') {
		const requested = Array.isArray(input.order) ? input.order : [];
		if (requested.some(path => typeof path !== 'string' || !path.trim())) { throw new Error('Provide the project paths in their new order.'); }
		const reordered: string[] = [];
		const seen = new Set<string>();
		for (const path of requested) {
			const canonical = await realpath(path).catch(() => path);
			if (!projects.includes(canonical) || seen.has(canonical)) { continue; }
			seen.add(canonical); reordered.push(canonical);
		}
		if (!reordered.length) { throw new Error('None of the provided paths match known projects.'); }
		projects = [...reordered, ...projects.filter(path => !seen.has(path))];
		await save(); broadcast();
	}
		else if (pathname === '/settings') {
			if (runs.size || tasks.some(task => task.status === 'running')) { throw new Error('Stop running tasks before changing settings.'); }
			const endpoint = new URL(text(input.endpoint)); if (!['https:', 'http:'].includes(endpoint.protocol)) { throw new Error('Use an HTTP or HTTPS model endpoint.'); }
			let parsedContextWindowOverrides: Record<string, number> = {};
			try {
				const parsed = JSON.parse(text(input.contextWindowOverrides) || '{}') as unknown;
				if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) { throw new Error(); }
				for (const [modelId, value] of Object.entries(parsed)) {
					if (!modelId.trim() || typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1_000 || value > 10_000_000) { throw new Error(); }
					parsedContextWindowOverrides[modelId] = value;
				}
			} catch { throw new Error('Context window overrides must be a JSON object mapping model IDs to whole token counts between 1,000 and 10,000,000.'); }
			const firecrawlUrl = new URL(text(input.firecrawlUrl) || process.env.FIRECRAWL_API_URL || 'https://api.firecrawl.dev');
			if (!['https:', 'http:'].includes(firecrawlUrl.protocol) || firecrawlUrl.username || firecrawlUrl.password || firecrawlUrl.pathname !== '/' || firecrawlUrl.search || firecrawlUrl.hash) { throw new Error('Enter a Firecrawl server URL, such as https://api.firecrawl.dev or http://localhost:3002.'); }
			const firecrawlKey = text(input.firecrawlKey) || process.env.FIRECRAWL_API_KEY || '';
			const enabled = typeof input.webSearchEnabled === 'boolean' ? input.webSearchEnabled : webSearchEnabled;
			if (enabled) {
				try {
					await checkWebSearch(firecrawlUrl.href, firecrawlKey);
				} catch (error) {
					const message = error instanceof Error ? error.message : String(error);
					throw new Error(`${message} Add a Firecrawl API key or use a working self-hosted server, then save again.`);
				}
			}
			enteredModelUrl = endpoint.href; process.env.CUSTOM_LLM_URL = enteredModelUrl;
			if (text(input.token)) { enteredModelToken = text(input.token); process.env.CUSTOM_LLM_TOKEN = enteredModelToken; }
			process.env.FIRECRAWL_API_URL = firecrawlUrl.href;
			if (text(input.firecrawlKey)) { enteredFirecrawlKey = text(input.firecrawlKey); process.env.FIRECRAWL_API_KEY = enteredFirecrawlKey; }
			model = text(input.model) || model;
			contextWindowOverrides = parsedContextWindowOverrides;
			webSearchEnabled = enabled;
			webSearchConfigVersion++;
			webSearchStatus = enabled ? 'ready' : 'unchecked'; webSearchMessage = enabled ? 'Firecrawl search is connected.' : '';
			await save(); broadcast();
		} else if (pathname === '/tasks') {
			if (!workspace) { throw new Error('Open a project first.'); }
			const task: SavedTask = { id: randomUUID(), title: 'New task', cwd: workspace, model: text(input.model).trim() || model, readOnly: input.readOnly === true, status: 'idle', messages: [], history: [], updatedAt: Date.now() };
			tasks.unshift(task); await save(); broadcast(); result = { id: task.id };
		} else {
			const match = pathname.match(/^\/tasks\/([^/]+)\/(send|cancel)$/);
			const task = tasks.find(item => item.id === match?.[1]);
			if (!task || !match) { response.writeHead(404).end(); return; }
			if (match[2] === 'cancel') { sessions.get(task.id)?.cancel(); if (task.status === 'running') { task.status = 'stopped'; } broadcast(); }
			else {
				const prompt = text(input.prompt).trim(); const attachedImages = images(input.images); if (!prompt && !attachedImages.length) { throw new Error('Write a message or attach an image first.'); }
				const questionId = text(input.questionId);
				if (questionId && !task.messages.some(message => message.id === questionId && message.role === 'questions' && !message.answered)) { throw new Error('These questions have already been answered.'); }
				if (task.status === 'running') {
					if (!questionId) { throw new Error('This task is already running.'); }
					sessions.get(task.id)?.cancel('user_answer');
					await taskRuns.get(task.id);
				} else if (sessions.get(task.id)?.running) {
					// Cancel marks the task stopped immediately so the UI can respond, but the
					// harness still has to unwind its current request and persist its transcript.
					// A quick resend must wait for that cleanup before starting the next turn.
					sessions.get(task.id)?.cancel(questionId ? 'user_answer' : 'cancelled');
					await taskRuns.get(task.id);
				}
				if (!state().settings.configured) { throw new Error('Set your model endpoint and API token in Settings.'); }
				task.model = text(input.model).trim() || task.model || model; task.readOnly = input.readOnly === true;
				const firstMessage = !task.messages.length;
				for (const message of task.messages) { if (message.role === 'questions') { message.answered = true; } }
				if (firstMessage) { task.title = (prompt || 'Image attachment').replace(/\s+/g, ' ').slice(0, 70); }
				task.messages.push({ id: randomUUID(), role: 'user', text: prompt, images: attachedImages }); task.status = 'running'; task.updatedAt = Date.now();
				if (firstMessage) {
					const titleRun = requestTaskTitle(prompt || 'Describe the attached image').then(async title => { if (title) { task.title = title; await save(); broadcast(); } }).catch(error => console.error('Could not generate task title:', error));
					runs.add(titleRun); void titleRun.finally(() => runs.delete(titleRun));
				}
				broadcast(); void save().catch(error => console.error('Could not save session:', error)); const running = run(task, prompt, attachedImages).catch(error => console.error(error)); taskRuns.set(task.id, running); runs.add(running); void running.finally(() => { runs.delete(running); if (taskRuns.get(task.id) === running) { taskRuns.delete(task.id); } });
			}
		}
		response.setHeader('Content-Type', 'application/json'); response.end(JSON.stringify(result));
	} catch (error) { response.writeHead(400, { 'Content-Type': 'application/json' }); response.end(JSON.stringify({ error: error instanceof Error ? error.message : String(error) })); }
});
await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
const address = server.address();
if (!address || typeof address === 'string') { throw new Error('Cannot start agent service.'); }
console.log(JSON.stringify({ port: address.port }));
if (webSearchEnabled) { verifyConfiguredWebSearch(); }
if (workspace) { void queueWorkspace(workspace).catch(error => { reviewError = String(error); broadcast(); }); }
async function close(): Promise<void> {
	if (closing) { return; } closing = true;
	for (const session of sessions.values()) { session.cancel(); }
	const deadline = setTimeout(() => process.exit(1), 12000);
	await pane.stop();
	await opening.catch(() => {});
	await Promise.allSettled([...runs]);
	await save(); await shutdownNativeObservability(); await pane.stop();
	server.closeAllConnections(); server.close(); clearTimeout(deadline); process.exit(0);
}
process.on('SIGINT', () => void close()); process.on('SIGTERM', () => void close());
if (process.env.CORE_AGENT_PARENT_PIPE) { process.stdin.resume(); process.stdin.on('end', () => void close()); }
