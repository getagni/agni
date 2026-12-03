// Copyright (c) 2026 Agni. Licensed under the GNU Affero General Public License v3.0.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { execFileSync, spawn } from 'node:child_process';
import { chmod, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
const runtime = process.env.CORE_AGENT_TEST_RUNTIME || fileURLToPath(new URL('../dist/runtime/desktop-server.js', import.meta.url));
const px0 = process.env.PX0_BINARY;
const token = 'test-desktop-secret';
async function waitFor(predicate) { for (let i = 0; i < 150; i++) { const result = await predicate(); if (result) { return result; } await new Promise(resolve => setTimeout(resolve, 30)); } throw new Error('Timed out'); }
async function launch(dir, endpoint, inheritTelemetry = true, inheritModel = true) {
	const clean = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(AGNI_LLM_|AGNI_JEV_API_KEY$|AGNI_ACCOUNT_ORIGIN$|CUSTOM_LLM_|AGENTO11Y_|OTEL_|CORE_AGENT_|FIRECRAWL_)/.test(key)));
	const telemetry = inheritTelemetry ? { AGENTO11Y_ENDPOINT: new URL(endpoint).origin, AGENTO11Y_AUTH_TOKEN: 'test', AGENTO11Y_AUTH_TENANT_ID: 'test', OTEL_EXPORTER_OTLP_ENDPOINT: new URL(endpoint).origin } : {};
	const modelEnvironment = inheritModel ? { AGNI_LLM_URL: endpoint, AGNI_LLM_KEY: 'test' } : {};
	const child = spawn(process.env.CORE_AGENT_TEST_NODE || process.execPath, [runtime], { env: { ...clean, CORE_AGENT_DATA_DIR: dir, CORE_AGENT_DESKTOP_TOKEN: token, CORE_AGENT_PX0: px0 || '/missing-px0', CORE_AGENT_PARENT_PIPE: '1', ...modelEnvironment, ...telemetry }, stdio: ['pipe', 'pipe', 'pipe'] });
	let stderr = ''; child.stderr.on('data', data => { stderr += data; });
	const done = new Promise(resolve => child.on('exit', resolve));
	const port = await new Promise((resolve, reject) => { const timer = setTimeout(() => reject(new Error(stderr)), 5000); child.stdout.once('data', chunk => { clearTimeout(timer); resolve(JSON.parse(String(chunk).split('\n')[0]).port); }); child.on('error', reject); });
	const url = `http://127.0.0.1:${port}`;
	const api = async (path, body) => { const response = await fetch(url + path, { method: body ? 'POST' : 'GET', headers: { 'x-core-agent-token': token, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }); const result = await response.json(); assert.equal(response.status, 200, JSON.stringify(result)); return result; };
	return { child, url, api, stop: async () => { child.stdin.end(); await done; } };
}
test('desktop persists real harness conversations, tools, cancellation, and isolates px0', { timeout: 25000 }, async t => {
	const dir = await mkdtemp(join(tmpdir(), 'core-desktop-test-'));
	t.after(() => rm(dir, { recursive: true, force: true }));
	await writeFile(join(dir, 'hello.txt'), 'hello desktop');
	const requests = [];
	const exports = [];
	let hold = false;
	const model = createServer(async (req, res) => {
		let body = ''; for await (const chunk of req) { body += chunk; } const request = JSON.parse(body);
		if (req.url !== '/chat') { exports.push({ path: req.url, body: request }); res.writeHead(200, { 'content-type': 'application/json' }).end('{}'); return; }
		if (request.model === 'openai/gpt-4o') { res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ choices: [{ message: { content: 'Read hello file' } }] })); return; }
		requests.push(request);
		if (hold) { return; }
		const message = requests.length === 1 ? { tool_calls: [{ id: 'read1', type: 'function', function: { name: 'read_file', arguments: '{"filePath":"hello.txt"}' } }] } : { content: 'Hello from the local harness.' };
		res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ choices: [{ message }] }));
	});
	await new Promise(resolve => model.listen(0, '127.0.0.1', resolve));
	t.after(() => { model.closeAllConnections(); model.close(); });
	const endpoint = `http://127.0.0.1:${model.address().port}/chat`;
	let app = await launch(dir, endpoint); t.after(() => app.child.kill());
	assert.equal((await fetch(app.url + '/state')).status, 401);
	assert.equal((await fetch(app.url + '/state', { headers: { 'x-core-agent-token': token, origin: 'https://untrusted.example' } })).status, 403);
	await app.api('/workspace', { path: dir });
	const task = await app.api('/tasks', { readOnly: true });
	await app.api(`/tasks/${task.id}/send`, { prompt: 'What does hello.txt say?', readOnly: true });
	const finished = await waitFor(async () => { const state = await app.api('/state'); return state.tasks[0].status !== 'running' && state; });
	assert.equal(finished.tasks[0].messages.find(message => message.role === 'tool').text, '1|hello desktop');
	assert.match(finished.tasks[0].messages.at(-1).text, /Hello from the local harness/);
	let reviewUrl;
	if (px0) {
		reviewUrl = finished.reviewUrl;
		assert.equal(new URL(reviewUrl).searchParams.get('coreAgentDesktop'), '1');
		const response = await fetch(reviewUrl);
		assert.equal(response.status, 200);
		assert.match(response.headers.get('content-security-policy'), /frame-ancestors tauri:/);
		const script = await fetch(new URL('static/app.js', reviewUrl));
		assert.equal(script.status, 200);
		assert.match(await script.text(), /embeddedInCoreAgent[\s\S]*hideRightInspector\(\)/);
		assert.equal((await fetch(new URL('/state', reviewUrl))).status, 404);
		assert.notEqual(new URL(reviewUrl).port, new URL(app.url).port);
	}
	await app.stop();
	if (reviewUrl) { await assert.rejects(fetch(reviewUrl)); }
	app = await launch(dir, endpoint);
	await app.api(`/tasks/${task.id}/send`, { prompt: 'Remember what you read?', readOnly: true });
	await waitFor(async () => (await app.api('/state')).tasks[0].status !== 'running');
	const history = requests.at(-1).messages;
	assert.ok(history.some(message => message.role === 'assistant' && message.content === 'Hello from the local harness.'));
	assert.ok(history.some(message => message.role === 'tool' && message.content === '1|hello desktop'));
	assert.equal(history.filter(message => message.role === 'system').length, 1);
	hold = true; const count = requests.length;
	await app.api(`/tasks/${task.id}/send`, { prompt: 'Wait for me', readOnly: true });
	await waitFor(() => requests.length > count);
	await app.api(`/tasks/${task.id}/cancel`, {});
	assert.equal((await app.api('/state')).tasks[0].status, 'stopped');
	hold = false;
	await app.api(`/tasks/${task.id}/send`, { prompt: 'Continue after stopping', readOnly: true });
	const resumed = await waitFor(async () => { const item = (await app.api('/state')).tasks[0]; return item.status !== 'running' && item; });
	assert.equal(resumed.status, 'idle');
	assert.match(resumed.messages.at(-1).text, /Hello from the local harness/);
	await app.stop();
	const generations = exports.filter(item => item.path === '/api/v1/generations:export').flatMap(item => item.body.generations);
	assert.ok(generations.length >= 3);
	assert.equal(new Set(generations.map(item => item.conversation_id)).size, 1, 'Conversation ID survives subsequent messages and app restarts');
	for (const path of ['/api/v1/workflow-steps:export', '/v1/traces', '/v1/metrics']) { assert.ok(exports.some(item => item.path === path), path); }
});

test('trusting a project loads its Grafana configuration and clears it on switch', { timeout: 10000 }, async t => {
	const first = await mkdtemp(join(tmpdir(), 'core-desktop-grafana-'));
	const second = await mkdtemp(join(tmpdir(), 'core-desktop-other-'));
	t.after(() => rm(first, { recursive: true, force: true }));
	t.after(() => rm(second, { recursive: true, force: true }));
	await writeFile(join(first, '.env.local'), 'AGENTO11Y_ENDPOINT=http://127.0.0.1:12345\nAGENTO11Y_AUTH_TOKEN=fixture-token\nAGENTO11Y_AUTH_TENANT_ID=fixture-tenant\n');
	const app = await launch(first, 'http://127.0.0.1:12345/chat', false);
	t.after(() => app.child.kill());
	await app.api('/workspace', { path: first });
	assert.equal((await app.api('/state')).settings.telemetry, false);
	await app.api('/workspace/trust', { path: await realpath(first), trusted: true });
	assert.equal((await app.api('/state')).settings.telemetry, true);
	await app.api('/workspace', { path: second });
	assert.equal((await app.api('/state')).settings.telemetry, false);
	await app.stop();
});

test('trusted project model credentials load after restart and clear on switch', { timeout: 10000 }, async t => {
	const first = await mkdtemp(join(tmpdir(), 'core-desktop-model-a-'));
	const second = await mkdtemp(join(tmpdir(), 'core-desktop-model-b-'));
	t.after(() => rm(first, { recursive: true, force: true }));
	t.after(() => rm(second, { recursive: true, force: true }));
	const endpoint = 'http://127.0.0.1:12345/chat';
	await writeFile(join(first, '.env.local'), `export AGNI_LLM_URL=${endpoint}\nexport AGNI_LLM_KEY=project-secret\n`);
	let app = await launch(first, endpoint, false, false);
	t.after(() => app.child.kill());
	assert.equal((await app.api('/state')).settings.configured, false);
	await app.api('/workspace', { path: first });
	assert.equal((await app.api('/state')).settings.configured, false);
	await app.api('/workspace/trust', { path: await realpath(first), trusted: true });
	assert.equal((await app.api('/state')).settings.configured, true);
	await app.stop();
	assert.doesNotMatch(await readFile(join(first, 'sessions.json'), 'utf8'), /project-secret/);
	app = await launch(first, endpoint, false, false);
	await waitFor(async () => (await app.api('/state')).settings.configured);
	await app.api('/workspace', { path: second });
	assert.equal((await app.api('/state')).settings.configured, false);
	await app.stop();
});

test('multiple projects and task model choices survive restart', { timeout: 10000 }, async t => {
	const first = await mkdtemp(join(tmpdir(), 'core-desktop-project-a-'));
	const second = await mkdtemp(join(tmpdir(), 'core-desktop-project-b-'));
	const firstPath = await realpath(first);
	const secondPath = await realpath(second);
	t.after(() => rm(first, { recursive: true, force: true }));
	t.after(() => rm(second, { recursive: true, force: true }));
	let app = await launch(first, 'http://127.0.0.1:12345/chat', false);
	t.after(() => app.child.kill());
	await app.api('/workspace', { path: first });
	const firstTask = await app.api('/tasks', { model: 'openai/gpt-4o' });
	await app.api('/workspace', { path: second });
	const secondTask = await app.api('/tasks', {});
	let state = await app.api('/state');
	assert.deepEqual(state.projects, [firstPath, secondPath]);
	assert.equal(state.tasks.find(task => task.id === firstTask.id).model, 'openai/gpt-4o');
	assert.equal(state.tasks.find(task => task.id === secondTask.id).cwd, secondPath);
	await app.stop();
	app = await launch(first, 'http://127.0.0.1:12345/chat', false);
	state = await app.api('/state');
	assert.deepEqual(state.projects, [firstPath, secondPath]);
	assert.equal(state.workspace, secondPath);
	assert.equal(state.tasks.find(task => task.id === firstTask.id).model, 'openai/gpt-4o');
	await app.stop();
});

test('project sidebar order persists across restart when reordered by drag and drop', { timeout: 10000 }, async t => {
	const first = await mkdtemp(join(tmpdir(), 'core-desktop-order-a-'));
	const second = await mkdtemp(join(tmpdir(), 'core-desktop-order-b-'));
	const third = await mkdtemp(join(tmpdir(), 'core-desktop-order-c-'));
	const paths = await Promise.all([first, second, third].map(path => realpath(path)));
	t.after(() => { for (const path of [first, second, third]) { void rm(path, { recursive: true, force: true }); } });
	let app = await launch(first, 'http://127.0.0.1:12345/chat', false);
	t.after(() => app.child.kill());
	await app.api('/workspace', { path: first });
	await app.api('/workspace', { path: second });
	await app.api('/workspace', { path: third });
	let state = await app.api('/state');
	assert.deepEqual(state.projects, paths);
	// Drag the third project to the top of the sidebar, like the desktop UI does.
	await app.api('/projects/reorder', { order: [paths[2], paths[0], paths[1]] });
	state = await app.api('/state');
	assert.deepEqual(state.projects, [paths[2], paths[0], paths[1]]);
	// Unknown or non-string paths are rejected instead of being appended to the list.
	await assert.rejects(() => app.api('/projects/reorder', { order: ['/no/such/project', 5, null] }), /Provide the project paths|match known projects/);
	state = await app.api('/state');
	assert.deepEqual(state.projects, [paths[2], paths[0], paths[1]]);
	// Partially known orders keep the known projects and append the rest in place.
	await app.api('/projects/reorder', { order: [paths[1]] });
	state = await app.api('/state');
	assert.deepEqual(state.projects, [paths[1], paths[2], paths[0]]);
	await app.stop();
	app = await launch(first, 'http://127.0.0.1:12345/chat', false);
	state = await app.api('/state');
	assert.deepEqual(state.projects, [paths[1], paths[2], paths[0]]);
	await app.stop();
});

test('web search setting persists and controls the tools offered to the agent', { timeout: 10000 }, async t => {
	const dir = await mkdtemp(join(tmpdir(), 'core-desktop-web-settings-'));
	t.after(() => rm(dir, { recursive: true, force: true }));
	const requests = [];
	const model = createServer(async (req, res) => {
		let body = ''; for await (const chunk of req) { body += chunk; }
		const request = JSON.parse(body);
		if (request.model !== 'openai/gpt-4o') { requests.push(request); }
		res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ choices: [{ message: { content: 'Done.' } }] }));
	});
	await new Promise(resolve => model.listen(0, '127.0.0.1', resolve));
	t.after(() => { model.closeAllConnections(); model.close(); });
	const endpoint = `http://127.0.0.1:${model.address().port}/chat`;
	const firecrawl = createServer((req, res) => {
		if (req.url !== '/v2/search' || req.headers.authorization !== 'Bearer test-firecrawl-key') { res.writeHead(403).end('{}'); return; }
		res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ success: true, data: { web: [{ title: 'Example', url: 'https://example.com' }] } }));
	});
	await new Promise(resolve => firecrawl.listen(0, '127.0.0.1', resolve));
	t.after(() => { firecrawl.closeAllConnections(); firecrawl.close(); });
	const firecrawlUrl = `http://127.0.0.1:${firecrawl.address().port}`;
	let app = await launch(dir, endpoint, false);
	t.after(() => app.child.kill());
	await app.api('/workspace', { path: dir });
	const task = await app.api('/tasks', { readOnly: true });
	const send = async prompt => { await app.api(`/tasks/${task.id}/send`, { prompt, readOnly: true }); await waitFor(async () => (await app.api('/state')).tasks[0].status !== 'running'); return requests.at(-1); };
	assert.equal((await app.api('/state')).settings.webSearchEnabled, false);
	const off = await send('Search the web');
	assert.ok(!off.tools.some(tool => ['web_search', 'web_fetch'].includes(tool.function.name)));
	assert.ok(!off.messages[0].content.includes('Use web_search'));
	const rejected = await fetch(app.url + '/settings', { method: 'POST', headers: { 'x-core-agent-token': token, 'content-type': 'application/json' }, body: JSON.stringify({ endpoint, model: 'z-ai/glm-5.2', webSearchEnabled: true, firecrawlUrl }) });
	assert.equal(rejected.status, 400);
	assert.match((await rejected.json()).error, /API key/);
	assert.equal((await app.api('/state')).settings.webSearchEnabled, false);
	await app.api('/settings', { endpoint, model: 'z-ai/glm-5.2', webSearchEnabled: true, firecrawlUrl, firecrawlKey: 'test-firecrawl-key' });
	assert.equal((await app.api('/state')).settings.webSearchEnabled, true);
	assert.equal((await app.api('/state')).settings.webSearchStatus, 'ready');
	const on = await send('Search again');
	assert.ok(on.tools.some(tool => tool.function.name === 'web_search'));
	assert.ok(on.tools.some(tool => tool.function.name === 'web_fetch'));
	await app.stop();
	app = await launch(dir, endpoint, false);
	assert.equal((await app.api('/state')).settings.webSearchEnabled, true);
	assert.equal((await app.api('/state')).settings.firecrawlKeyConfigured, false);
	await waitFor(async () => (await app.api('/state')).settings.webSearchStatus === 'error');
	const unavailable = await send('Search once more');
	assert.ok(!unavailable.tools.some(tool => tool.function.name === 'web_search'));
	await writeFile(join(dir, '.env.local'), `FIRECRAWL_API_URL=${firecrawlUrl}\nFIRECRAWL_API_KEY=test-firecrawl-key\n`);
	await app.api('/workspace/trust', { path: await realpath(dir), trusted: true });
	await waitFor(async () => (await app.api('/state')).settings.webSearchStatus === 'ready');
	const restored = await send('Search after project configuration');
	assert.ok(restored.tools.some(tool => tool.function.name === 'web_search'));
	await app.stop();
});

test('unreadable optional telemetry file does not block opening a project', { timeout: 10000 }, async t => {
	const dir = await mkdtemp(join(tmpdir(), 'core-desktop-unreadable-env-'));
	t.after(() => rm(dir, { recursive: true, force: true }));
	const env = join(dir, '.env.local');
	await writeFile(env, 'AGENTO11Y_ENDPOINT=http://127.0.0.1:12345\n');
	await chmod(env, 0o000);
	const app = await launch(dir, 'http://127.0.0.1:12345/chat', false);
	t.after(() => app.child.kill());
	await app.api('/workspace', { path: dir });
	await app.api('/workspace/trust', { path: await realpath(dir), trusted: true });
	const state = await app.api('/state');
	assert.equal(state.workspace, await realpath(dir));
	assert.equal(state.settings.telemetry, false);
	await app.stop();
});

test('untrusted projects start Read Only and shell approvals are typed and single-use', { timeout: 15000 }, async t => {
	const dir = await mkdtemp(join(tmpdir(), 'agni-shell-approval-'));
	t.after(() => rm(dir, { recursive: true, force: true }));
	execFileSync('git', ['init', '-q'], { cwd: dir });
	await writeFile(join(dir, 'existing.txt'), 'Existing local work');
	const command = 'printf "%s" "${AGNI_LLM_KEY-unset}" > approved.txt';
	let call = 0;
	const model = createServer(async (request, response) => {
		let body = '';
		for await (const chunk of request) { body += chunk; }
		const { model, messages } = JSON.parse(body);
		const finished = messages.at(-1)?.role === 'tool' && messages.at(-1).content.startsWith('Exit code: 0');
		const message = model === 'openai/gpt-4o' || finished ? { content: 'Done.' } : {
			tool_calls: [{ id: `run-${++call}`, type: 'function', function: { name: 'run_shell', arguments: JSON.stringify({ command }) } }],
		};
		response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ choices: [{ message }] }));
	});
	await new Promise(resolve => model.listen(0, '127.0.0.1', resolve));
	t.after(() => { model.closeAllConnections(); model.close(); });
	const app = await launch(dir, `http://127.0.0.1:${model.address().port}/chat`, false);
	t.after(() => app.child.kill());
	await app.api('/workspace', { path: dir });
	const task = await app.api('/tasks', {});
	assert.equal((await app.api('/state')).tasks[0].readOnly, true);
	const sendPath = `/tasks/${task.id}/send`;
	await assert.rejects(() => app.api(sendPath, { prompt: 'Run the check.', readOnly: false }), /Trust this project/);
	await app.api('/workspace/trust', { path: await realpath(dir), trusted: true });
	await assert.rejects(() => app.api(sendPath, { prompt: 'Run the check.', readOnly: false }), /uncommitted changes/);
	const agent = { readOnly: false, allowDirty: true };
	await app.api(sendPath, { prompt: 'Run the check.', ...agent });
	const pending = () => waitFor(async () => (await app.api('/state')).tasks[0].messages.findLast(message => message.shellApproval && !message.answered));
	const first = await pending();
	await assert.rejects(() => app.api(sendPath, { prompt: 'Run this exact command once', questionId: first.id, ...agent }), /Choose whether to approve/);
	await assert.rejects(() => readFile(join(dir, 'approved.txt')), { code: 'ENOENT' });
	await app.api(sendPath, { prompt: 'Approved', questionId: first.id, shellApproved: true, ...agent });
	await waitFor(async () => (await app.api('/state')).tasks[0].status !== 'running');
	assert.equal(await readFile(join(dir, 'approved.txt'), 'utf8'), 'unset');
	await assert.rejects(() => app.api(sendPath, { prompt: 'Approved again', questionId: first.id, shellApproved: true, ...agent }), /already been answered/);
	await app.api(sendPath, { prompt: 'Run the check again.', ...agent });
	assert.notEqual((await pending()).id, first.id);
	await app.stop();
});

test('the desktop composer preserves rejected drafts and recovers its event stream', { skip: !process.env.AGNI_UI_TESTS, timeout: 25000 }, async t => {
	const { chromium } = await import('playwright-core');
	const dir = await mkdtemp(join(tmpdir(), 'agni-browser-test-'));
	t.after(() => rm(dir, { recursive: true, force: true }));
	let modelCalls = 0;
	const model = createServer(async (req, res) => {
		let body = '';
		for await (const chunk of req) { body += chunk; }
		if (req.headers.authorization !== 'Bearer browser-test-key') { res.writeHead(401).end('{}'); return; }
		const value = JSON.parse(body);
		modelCalls++;
		if (value.stream) { return; }
		res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ choices: [{ message: { content: 'OK' } }] }));
	});
	await new Promise(resolve => model.listen(0, '127.0.0.1', resolve));
	t.after(() => { model.closeAllConnections(); model.close(); });
	const endpoint = `http://127.0.0.1:${model.address().port}/chat`;
	const app = await launch(dir, endpoint, false, false);
	t.after(() => app.child.kill());
	await app.api('/workspace', { path: dir });
	const browser = await chromium.launch({ channel: 'chrome' });
	t.after(() => browser.close());
	const page = await browser.newPage();
	await page.route('https://api.github.com/**', route => route.abort());
	await page.route('**/events', route => route.abort());
	await page.goto(`${app.url}/#${token}`);
	await page.getByText('Connection lost · Reconnecting').waitFor();
	await page.unroute('**/events');
	await page.getByText('Connect a model to send messages').waitFor();
	await page.locator('.brand img').evaluate(image => image.decode());
	await page.locator('.empty img').evaluate(image => image.decode());
	assert.equal(modelCalls, 0);
	assert.equal(await page.locator('#mode').inputValue(), 'read');
	assert.ok(await page.locator('#mode option[value="agent"]').isDisabled());
	await page.getByRole('button', { name: 'Connect model' }).click();
	await page.locator('#endpoint').fill(endpoint);
	await page.locator('#api-token').fill('invalid-browser-key');
	await page.getByRole('button', { name: 'Test model connection' }).click();
	await page.getByText('Model connection failed (HTTP 401)', { exact: false }).waitFor();
	await page.locator('#api-token').fill('browser-test-key');
	await page.getByRole('button', { name: 'Test model connection' }).click();
	await page.getByText('Save to use this setup.', { exact: false }).waitFor();
	await page.locator('#settings-save').click();
	await page.locator('#settings-dialog').waitFor({ state: 'hidden' });
	const sendPath = '**/tasks/*/send';
	await page.route(sendPath, route => route.fulfill({ status: 400, json: { error: 'Fixture rejected the message' } }));
	await page.locator('#prompt').fill('Keep this draft');
	await page.getByRole('button', { name: 'Send message' }).click();
	await page.getByText('Fixture rejected the message').waitFor();
	assert.equal(await page.locator('#prompt').inputValue(), 'Keep this draft');
	assert.equal(await page.getByRole('button', { name: 'Stop task' }).count(), 0);
	await page.unroute(sendPath);
	await page.getByRole('button', { name: 'Send message' }).click();
	await page.getByRole('button', { name: 'Stop task' }).waitFor();
	await page.locator('#prompt').press('Enter');
	assert.ok(await page.getByRole('button', { name: 'Stop task' }).isVisible());
	await page.getByRole('button', { name: 'Stop task' }).click();
	await page.getByText('Stopped · Send a message to continue').waitFor();
	await browser.close();
	await app.stop();
});

test('finish_reason clears the running state even when the provider keeps its stream open', { timeout: 15000 }, async t => {
	const dir = await mkdtemp(join(tmpdir(), 'core-desktop-stream-'));
	t.after(() => rm(dir, { recursive: true, force: true }));
	let finish;
	let closeStream;
	let fail = false;
	const model = createServer(async (req, res) => {
		let body = ''; for await (const chunk of req) { body += chunk; }
		if (JSON.parse(body).model === 'openai/gpt-4o') { res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ choices: [{ message: { content: 'Streaming test' } }] })); return; }
		if (req.url !== '/chat') { res.writeHead(200).end('{}'); return; }
		if (fail) { res.writeHead(500).end('Provider unavailable'); return; }
		res.writeHead(200, { 'content-type': 'text/event-stream' });
		res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'First token' } }] })}\n\n`);
		finish = () => res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\n`);
		closeStream = () => res.end();
	});
	await new Promise(resolve => model.listen(0, '127.0.0.1', resolve));
	t.after(() => { model.closeAllConnections(); model.close(); });
	const app = await launch(dir, `http://127.0.0.1:${model.address().port}/chat`);
	t.after(() => app.child.kill());
	await app.api('/workspace', { path: dir });
	const task = await app.api('/tasks', { readOnly: true });
	const abort = new AbortController();
	const stream = await fetch(app.url + '/events', { headers: { 'x-core-agent-token': token }, signal: abort.signal });
	const reader = stream.body.getReader();
	const streamed = (async () => {
		let data = '';
		while (!data.includes('First token')) { const chunk = await reader.read(); if (chunk.done) { throw new Error('Stream ended early'); } data += new TextDecoder().decode(chunk.value); }
		return data;
	})();
	await app.api(`/tasks/${task.id}/send`, { prompt: 'Hello', readOnly: true });
	assert.match(await streamed, /First token/);
	assert.equal((await app.api('/state')).tasks[0].status, 'running');
	finish();
	await waitFor(async () => (await app.api('/state')).tasks[0].status === 'idle');
	closeStream(); abort.abort();
	fail = true;
	await app.api(`/tasks/${task.id}/send`, { prompt: 'Try again', readOnly: true });
	const failed = await waitFor(async () => { const task = (await app.api('/state')).tasks[0]; return task.status === 'error' && task; });
	assert.match(failed.messages.at(-1).text, /500|Provider unavailable/);
	await app.stop();
});

test('final tokens arriving in the [DONE] chunk are kept and the task stops running', { timeout: 15000 }, async t => {
	const dir = await mkdtemp(join(tmpdir(), 'core-desktop-stream-done-'));
	t.after(() => rm(dir, { recursive: true, force: true }));
	const model = createServer(async (req, res) => {
		let body = ''; for await (const chunk of req) { body += chunk; }
		if (JSON.parse(body).model === 'openai/gpt-4o') { res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ choices: [{ message: { content: 'Streaming test' } }] })); return; }
		if (req.url !== '/chat') { res.writeHead(200).end('{}'); return; }
		res.writeHead(200, { 'content-type': 'text/event-stream' });
		// The terminal chunk carries the closing sentence tokens and [DONE] in a single
		// network write, and the provider leaves the connection open afterwards.
		res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'The answer begins.' } }] })}\n\n`);
		res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: ' The closing sentence.' }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`);
	});
	await new Promise(resolve => model.listen(0, '127.0.0.1', resolve));
	t.after(() => { model.closeAllConnections(); model.close(); });
	const app = await launch(dir, `http://127.0.0.1:${model.address().port}/chat`);
	t.after(() => app.child.kill());
	await app.api('/workspace', { path: dir });
	const task = await app.api('/tasks', { readOnly: true });
	await app.api(`/tasks/${task.id}/send`, { prompt: 'Hello', readOnly: true });
	const completed = await waitFor(async () => { const item = (await app.api('/state')).tasks[0]; return item.status !== 'running' && item; });
	assert.equal(completed.status, 'idle');
	const assistant = completed.messages.filter(message => message.role === 'assistant').at(-1);
	assert.ok(assistant, 'expected an assistant message');
	assert.equal(assistant.text, 'The answer begins. The closing sentence.');
	await app.stop();
});

test('a completed chat does not wait for Grafana exporters to flush', { timeout: 15000 }, async t => {
	const dir = await mkdtemp(join(tmpdir(), 'core-desktop-telemetry-flush-'));
	t.after(() => rm(dir, { recursive: true, force: true }));
	const heldResponses = [];
	let holdExports = true;
	const model = createServer(async (req, res) => {
		let body = ''; for await (const chunk of req) { body += chunk; }
		if (req.url === '/chat') {
			res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ choices: [{ message: { content: 'Hey! What’s up?' } }] }));
			return;
		}
		if (holdExports) { heldResponses.push(res); }
		else { res.writeHead(200, { 'content-type': 'application/json' }).end('{}'); }
	});
	await new Promise(resolve => model.listen(0, '127.0.0.1', resolve));
	t.after(() => { model.closeAllConnections(); model.close(); });
	const endpoint = `http://127.0.0.1:${model.address().port}/chat`;
	const app = await launch(dir, endpoint);
	t.after(() => app.child.kill());
	await app.api('/workspace', { path: dir });
	const task = await app.api('/tasks', { readOnly: true });
	try {
		await app.api(`/tasks/${task.id}/send`, { prompt: 'yo whats up', readOnly: true });
		await waitFor(() => heldResponses.length > 0);
		const completed = await waitFor(async () => {
			const item = (await app.api('/state')).tasks[0];
			return item.status === 'idle' && item;
		});
		assert.match(completed.messages.at(-1).text, /Hey! What’s up/);
	} finally {
		holdExports = false;
		for (const response of heldResponses) { response.writeHead(200, { 'content-type': 'application/json' }).end('{}'); }
		await app.stop();
	}
});

test('questions and compact GPT-4o titles survive restart and answers continue the conversation', { timeout: 15000 }, async t => {
	const dir = await mkdtemp(join(tmpdir(), 'core-desktop-questions-'));
	t.after(() => rm(dir, { recursive: true, force: true }));
	const requests = [];
	const titles = [];
	const model = createServer(async (req, res) => {
		let body = ''; for await (const chunk of req) { body += chunk; }
		const request = JSON.parse(body);
		res.writeHead(200, { 'content-type': 'application/json' });
		if (request.model === 'openai/gpt-4o') {
			titles.push(request); res.end(JSON.stringify({ choices: [{ message: { content: '"Choose commit scope."' } }] })); return;
		}
		requests.push(request);
		const message = requests.length === 1 ? { tool_calls: [{ id: 'ask1', type: 'function', function: { name: 'askQuestions', arguments: JSON.stringify({ questions: [{ question: 'What should this commit include?', choices: [{ label: 'Just src/', description: 'Only the refactoring.' }, { label: 'Everything' }] }, { question: 'Anything else?' }] }) } }] } : { content: 'I will include only src/.' };
		res.end(JSON.stringify({ choices: [{ message }] }));
	});
	await new Promise(resolve => model.listen(0, '127.0.0.1', resolve));
	t.after(() => { model.closeAllConnections(); model.close(); });
	const endpoint = `http://127.0.0.1:${model.address().port}/chat`;
	let app = await launch(dir, endpoint, false); t.after(() => app.child.kill());
	await app.api('/workspace', { path: dir });
	const task = await app.api('/tasks', { readOnly: true });
	await app.api(`/tasks/${task.id}/send`, { prompt: 'Help me choose which files to include in this commit', readOnly: true });
	const paused = await waitFor(async () => { const item = (await app.api('/state')).tasks[0]; return item.status === 'idle' && item.title === 'Choose commit scope' && item; });
	const questions = paused.messages.find(message => message.role === 'questions');
	assert.deepEqual(questions.questions, [
		{ question: 'What should this commit include?', choices: [{ label: 'Just src/', description: 'Only the refactoring.' }, { label: 'Everything' }], multiSelect: false, allowFreeformInput: true },
		{ question: 'Anything else?', choices: [], multiSelect: false, allowFreeformInput: true },
	]);
	assert.ok(!paused.messages.some(message => message.text.includes('Questions for you:')));
	assert.equal(titles.length, 1);
	assert.equal(titles[0].stream, false);
	assert.equal(titles[0].tools, undefined);
	await app.stop(); app = await launch(dir, endpoint, false);
	assert.equal((await app.api('/state')).tasks[0].title, 'Choose commit scope');
	await app.api(`/tasks/${task.id}/send`, { prompt: 'What should this commit include?\nJust src/\n\nAnything else?\nNo', questionId: questions.id, readOnly: true });
	const resumed = await waitFor(async () => { const item = (await app.api('/state')).tasks[0]; return item.status === 'idle' && item; });
	assert.equal(resumed.messages.find(message => message.id === questions.id).answered, true);
	assert.ok(requests.at(-1).messages.some(message => message.role === 'user' && message.content.includes('Just src/')));
	assert.equal(titles.length, 1);
	const duplicate = await fetch(`${app.url}/tasks/${task.id}/send`, { method: 'POST', headers: { 'x-core-agent-token': token, 'content-type': 'application/json' }, body: JSON.stringify({ prompt: 'duplicate', questionId: questions.id }) });
	assert.equal(duplicate.status, 400);
	await app.stop();
});
