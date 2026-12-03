// Copyright (c) 2026 Agni. Licensed under the GNU Affero General Public License v3.0.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));

async function fixture(t, handler) {
	const cwd = await mkdtemp(join(tmpdir(), 'core-agent-test-'));
	t.after(() => rm(cwd, { recursive: true, force: true }));
	const requests = [];
	const server = createServer(async (req, res) => {
		let body = '';
		for await (const chunk of req) { body += chunk; }
		const parsed = body ? JSON.parse(body) : undefined;
		requests.push({ path: req.url, body: parsed, authorization: req.headers.authorization });
		try { await handler(req.url, parsed, res); }
		catch (error) { res.writeHead(500); res.end(String(error)); }
	});
	const listening = once(server, 'listening');
	server.listen(0, '127.0.0.1');
	await listening;
	t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
	const url = `http://127.0.0.1:${server.address().port}`;
	return { cwd, requests, url };
}
function launch(cwd, args, env = {}, nodeArgs = []) {
	const cleanEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(AGNI_LLM_|CUSTOM_LLM_|AGENTO11Y_|OTEL_|CORE_AGENT_SEARXNG_URL$|FIRECRAWL_|AGNI_JEV_API_KEY$)/.test(key)));
	const child = spawn(process.execPath, [...nodeArgs, cli, ...args], { cwd, env: { ...cleanEnv, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
	let stdout = '', stderr = '';
	child.stdout.on('data', data => { stdout += data; });
	child.stderr.on('data', data => { stderr += data; });
	const done = new Promise((resolve, reject) => {
		const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error(`Timed out: ${stderr}`)); }, 10000);
		child.on('error', reject);
		child.on('close', code => { clearTimeout(timer); resolve({ code, stdout, stderr }); });
	});
	return { child, done };
}
function json(res, message) { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ choices: [{ message }] })); }
function call(name, parameters, id = 'call-1') { return { id, type: 'function', function: { name, arguments: JSON.stringify(parameters) } }; }

test('help and startup do not need credentials or a workspace', async () => {
	const help = await launch(tmpdir(), ['--help']).done;
	const ready = await launch(tmpdir(), ['--check-startup']).done;
	assert.equal(help.code, 0);
	assert.match(help.stdout, /px0 -agent/);
	assert.match(help.stdout, /AGNI_LLM_KEY/);
	assert.equal(ready.code, 0);
	assert.ok(JSON.parse(ready.stdout).readyMs > 0);
});

test('the Agni provider variables take precedence as a pair', async t => {
	const f = await fixture(t, (_path, _body, res) => json(res, { content: 'Configured.' }));
	const env = { CUSTOM_LLM_URL: `${f.url}/legacy`, CUSTOM_LLM_TOKEN: 'legacy-test-key' };
	const incomplete = await launch(f.cwd, ['--read-only', '--prompt', 'Hello'], { ...env, AGNI_LLM_URL: `${f.url}/chat` }).done;
	assert.equal(incomplete.code, 1);
	assert.match(incomplete.stderr, /AGNI_LLM_KEY/);
	assert.equal(f.requests.length, 0);
	const complete = await launch(f.cwd, ['--read-only', '--prompt', 'Hello'], {
		...env, AGNI_LLM_URL: `${f.url}/chat`, AGNI_LLM_KEY: 'agni-test-key', AGNI_LLM_MODEL: 'example/test-model',
	}).done;
	assert.equal(complete.code, 0, complete.stderr);
	assert.equal(f.requests[0].path, '/chat');
	assert.equal(f.requests[0].authorization, 'Bearer agni-test-key');
	assert.equal(f.requests[0].body.model, 'example/test-model');
});

test('SWE-bench CLI writes a failed prediction and exits nonzero for an incomplete run', async t => {
	const f = await fixture(t, (_path, _body, res) => json(res, { content: 'I cannot verify this fix.' }));
	await writeFile(join(f.cwd, 'app.py'), 'def add(a, b):\n    return a - b\n');
	for (const args of [['init', '-q'], ['config', 'user.email', 'test@example.com'], ['config', 'user.name', 'Test'], ['add', '-A'], ['commit', '-q', '-m', 'base']]) {
		const result = spawnSync('git', args, { cwd: f.cwd, encoding: 'utf8' });
		assert.equal(result.status, 0, result.stderr);
	}
	const instancePath = join(f.cwd, 'instance.json');
	const predictionPath = join(f.cwd, 'prediction.json');
	await writeFile(instancePath, JSON.stringify({ instance_id: 'x/y-1', repo: 'x/y', base_commit: 'HEAD', problem_statement: 'Fix add.' }));
	const declined = await launch(f.cwd, ['--swebench-instance', instancePath, '--cwd', f.cwd]).done;
	assert.equal(declined.code, 1);
	assert.match(declined.stderr, /--disposable-checkout/);
	const result = await launch(f.cwd, ['--swebench-instance', instancePath, '--disposable-checkout', '--swebench-output', predictionPath, '--cwd', f.cwd, '--read-only'], {
		CUSTOM_LLM_URL: `${f.url}/chat`, CUSTOM_LLM_TOKEN: 'test',
	}).done;
	assert.equal(result.code, 1, result.stderr);
	const [prediction] = JSON.parse(await readFile(predictionPath, 'utf8'));
	assert.equal(prediction.run_status, 'failed');
	assert.equal(prediction.model_patch, '');
	assert.match(result.stderr, /status=failed/);
});

test('fragmented SSE tool call, instruction discovery, and all Grafana export channels', async t => {
	let turns = 0;
	const f = await fixture(t, (path, body, res) => {
		if (path !== '/chat') { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{}'); return; }
		if (turns++ === 0) {
			res.writeHead(200, { 'content-type': 'text/event-stream' });
			const events = [
				{ id: 'response-1', model: 'test-model', choices: [], usage: { prompt_tokens: 12, completion_tokens: 4, total_tokens: 16, prompt_tokens_details: { cached_tokens: 2 }, completion_tokens_details: { reasoning_tokens: 1 } } },
				{ choices: [{ delta: { tool_calls: [{ index: 0, id: 'read-1', function: { name: 'read_file', arguments: '{"file' } }] } }] },
				{ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: 'Path":"hello.txt"}' } }] } }] },
			];
			const data = events.map(event => `data: ${JSON.stringify(event)}\r\n\r\n`).join('') + 'data: [DONE]\n\n';
			res.write(data.slice(0, 29)); res.end(data.slice(29));
		} else { json(res, { content: 'The file says hello.' }); }
	});
	await writeFile(join(f.cwd, 'hello.txt'), 'hello');
	await writeFile(join(f.cwd, 'AGENTS.md'), 'Use concise answers.');
	const result = await launch(f.cwd, ['--prompt', 'What does hello.txt say?', '--read-only', '--model', 'test-model'], {
		CUSTOM_LLM_URL: `${f.url}/chat`, CUSTOM_LLM_TOKEN: 'test',
		AGENTO11Y_ENDPOINT: f.url, AGENTO11Y_AUTH_TOKEN: 'test', AGENTO11Y_AUTH_TENANT_ID: 'test',
		AGENTO11Y_CAPTURE_CONTENT: '1',
		OTEL_EXPORTER_OTLP_ENDPOINT: f.url,
	}).done;
	assert.equal(result.code, 0, result.stderr);
	const modelRequests = f.requests.filter(r => r.path === '/chat');
	assert.equal(modelRequests.length, 2);
	assert.match(modelRequests[0].body.messages[0].content, /Use concise answers/);
	assert.equal(modelRequests[1].body.messages.find(m => m.role === 'tool').content, '1|hello');
	assert.match(result.stdout, /The file says hello/);
	const paths = new Set(f.requests.map(r => r.path));
	for (const path of ['/api/v1/generations:export', '/api/v1/workflow-steps:export', '/v1/traces', '/v1/metrics']) { assert.ok(paths.has(path), path); }
	const generations = f.requests.filter(r => r.path === '/api/v1/generations:export').flatMap(r => r.body.generations);
	assert.ok(generations.every(g => g.agent_name === 'coreAgentHarness' && g.agent_version && g.input.length && g.output.length));
	assert.ok(generations.some(g => g.parent_generation_ids?.length));
	const generation = generations.find(g => g.response_id === 'response-1');
	assert.equal(generation.response_model, 'test-model');
	assert.deepEqual(generation.usage, { input_tokens: '12', output_tokens: '4', total_tokens: '16', cache_read_input_tokens: '2', cache_write_input_tokens: '0', reasoning_tokens: '1' });
});

test('read-only mode rejects unadvertised edits', async t => {
	let turns = 0;
	const f = await fixture(t, (_path, _body, res) => {
		json(res, turns++ === 0 ? { tool_calls: [call('replace_string_in_file', { filePath: 'hello.txt', oldString: 'hello', newString: 'changed' })] } : { content: 'No changes made.' });
	});
	await writeFile(join(f.cwd, 'hello.txt'), 'hello');
	const result = await launch(f.cwd, ['--read-only', '--prompt', 'What is in this file?'], { CUSTOM_LLM_URL: `${f.url}/chat`, CUSTOM_LLM_TOKEN: 'test' }).done;
	assert.equal(result.code, 0, result.stderr);
	assert.equal(await readFile(join(f.cwd, 'hello.txt'), 'utf8'), 'hello');
	assert.deepEqual(f.requests[0].body.tools.map(t => t.function.name).sort(), ['askQuestions', 'grep_search', 'list_dir', 'read_file', 'web_fetch', 'web_search']);
});

test('default Grafana exports preserve metadata without conversation content', async t => {
	const f = await fixture(t, (path, _body, res) => {
		if (path === '/chat') { json(res, { content: 'fixture-private-reply' }); }
		else { res.writeHead(200, { 'content-type': 'application/json' }).end('{}'); }
	});
	const result = await launch(f.cwd, ['--read-only', '--prompt', 'fixture-private-request'], {
		AGNI_LLM_URL: `${f.url}/chat`, AGNI_LLM_KEY: 'test-model-key',
		AGENTO11Y_ENDPOINT: f.url, AGENTO11Y_AUTH_TOKEN: 'test', AGENTO11Y_AUTH_TENANT_ID: 'test', OTEL_EXPORTER_OTLP_ENDPOINT: f.url,
	}).done;
	assert.equal(result.code, 0, result.stderr);
	const exports = f.requests.filter(request => request.path !== '/chat');
	for (const path of ['/api/v1/generations:export', '/api/v1/workflow-steps:export', '/v1/traces', '/v1/metrics']) {
		assert.ok(exports.some(request => request.path === path), path);
	}
	assert.doesNotMatch(JSON.stringify(exports), /fixture-private-(request|reply)/);
	const [generation] = exports.find(request => request.path === '/api/v1/generations:export').body.generations;
	assert.equal(generation.agent_name, 'coreAgentHarness');
	assert.ok(generation.agent_version);
	assert.deepEqual(generation.input, []);
	assert.deepEqual(generation.output, []);
});

test('headless run can disable web tools for a benchmark', async t => {
	const f = await fixture(t, (_path, _body, res) => json(res, { content: 'Done.' }));
	const result = await launch(f.cwd, ['--read-only', '--no-web-search', '--prompt', 'Inspect this workspace'], {
		CUSTOM_LLM_URL: `${f.url}/chat`, CUSTOM_LLM_TOKEN: 'test',
	}).done;
	assert.equal(result.code, 0, result.stderr);
	const tools = f.requests[0].body.tools.map(item => item.function.name);
	assert.ok(!tools.includes('web_search'));
	assert.ok(!tools.includes('web_fetch'));
});

test('read-only agent searches the web through a configured SearXNG instance', async t => {
	let turns = 0;
	const f = await fixture(t, (path, _body, res) => {
		if (path.startsWith('/search?')) {
			res.writeHead(200, { 'content-type': 'application/json' });
			res.end(JSON.stringify({ results: [{ title: 'Release notes', url: 'https://example.org/releases', content: 'Current release details' }] }));
			return;
		}
		json(res, turns++ === 0 ? { tool_calls: [call('web_search', { query: 'latest release', provider: 'searxng' })] } : { content: 'Found release notes.' });
	});
	const result = await launch(f.cwd, ['--read-only', '--prompt', 'Find release notes'], {
		CUSTOM_LLM_URL: `${f.url}/chat`, CUSTOM_LLM_TOKEN: 'test', CORE_AGENT_SEARXNG_URL: f.url,
	}).done;
	assert.equal(result.code, 0, result.stderr);
	assert.match(result.stdout, /Found release notes/);
	assert.equal(f.requests.filter(request => request.path.startsWith('/search?')).length, 1);
	const toolResult = f.requests.filter(request => request.path === '/chat')[1].body.messages.find(message => message.role === 'tool');
	assert.equal(JSON.parse(toolResult.content).results[0].url, 'https://example.org/releases');
});

test('read-only agent searches and reads a page through Firecrawl', async t => {
	let turns = 0;
	const f = await fixture(t, (path, _body, res) => {
		if (path === '/v2/search') {
			res.writeHead(200, { 'content-type': 'application/json' });
			res.end(JSON.stringify({ success: true, data: { web: [{ title: 'Release notes', url: 'https://example.org/releases', description: 'Latest release' }] } }));
			return;
		}
		if (path === '/v2/scrape') {
			res.writeHead(200, { 'content-type': 'application/json' });
			res.end(JSON.stringify({ success: true, data: { markdown: '# Release notes\nThe new version is available.', metadata: { title: 'Release notes' } } }));
			return;
		}
		const message = turns++ === 0 ? { tool_calls: [call('web_search', { query: 'latest release' })] }
			: turns === 2 ? { tool_calls: [call('web_fetch', { url: 'https://example.org/releases' }, 'call-2')] }
				: { content: 'The new version is available.' };
		json(res, message);
	});
	const result = await launch(f.cwd, ['--read-only', '--prompt', 'Find and read release notes'], {
		CUSTOM_LLM_URL: `${f.url}/chat`, CUSTOM_LLM_TOKEN: 'test', FIRECRAWL_API_URL: f.url,
	}).done;
	assert.equal(result.code, 0, result.stderr);
	assert.match(result.stdout, /The new version is available/);
	assert.equal(f.requests.filter(request => request.path === '/v2/search').length, 1);
	assert.equal(f.requests.filter(request => request.path === '/v2/scrape').length, 1);
	const toolResults = f.requests.filter(request => request.path === '/chat').flatMap(request => request.body.messages.filter(message => message.role === 'tool'));
	assert.ok(toolResults.some(message => JSON.parse(message.content).results?.[0]?.url === 'https://example.org/releases'));
	assert.ok(toolResults.some(message => JSON.parse(message.content).markdown?.includes('new version')));
});

test('SIGTERM cancels an outstanding model request', async t => {
	let requested;
	const started = new Promise(resolve => { requested = resolve; });
	const f = await fixture(t, () => requested());
	const run = launch(f.cwd, ['--prompt', 'Hello'], { CUSTOM_LLM_URL: `${f.url}/chat`, CUSTOM_LLM_TOKEN: 'test' });
	await started;
	run.child.kill('SIGTERM');
	const result = await run.done;
	assert.equal(result.code, 130, result.stderr);
});

test('a native replacement changes the file and is returned to the shared loop', async t => {
	let turns = 0;
	const f = await fixture(t, (_path, _body, res) => {
		const messages = [
			{ tool_calls: [call('replace_string_in_file', { filePath: 'hello.txt', oldString: 'hello', newString: 'updated' })] },
			{ tool_calls: [call('read_file', { filePath: 'hello.txt' }, 'verify-1')] },
			{ tool_calls: [call('task_complete', { summary: 'Updated and verified hello.txt' }, 'complete-1')] },
			{ content: 'Updated and verified.' },
		];
		json(res, messages[Math.min(turns++, messages.length - 1)]);
	});
	await writeFile(join(f.cwd, 'hello.txt'), 'hello');
	const result = await launch(f.cwd, ['--prompt', 'Replace hello with updated in hello.txt and verify.'], { CUSTOM_LLM_URL: `${f.url}/chat`, CUSTOM_LLM_TOKEN: 'test' }).done;
	assert.equal(result.code, 0, result.stderr);
	assert.equal(await readFile(join(f.cwd, 'hello.txt'), 'utf8'), 'updated');
	assert.ok(f.requests.some(r => r.body.messages.some(m => m.role === 'tool' && m.content === '1|updated')));
});

test('an earlier failed tool does not halt completion after a successful verification', async t => {
	let turns = 0;
	const f = await fixture(t, (path, _body, res) => {
		if (path === '/api/alpha/decisions') {
			res.writeHead(200, { 'content-type': 'application/json' });
			res.end(JSON.stringify({
				answers: { safety: { type: 'choice', choice: 'safe', probabilities: { safe: 0.99, unsafe: 0.01 } } },
			}));
			return;
		}
		const messages = [
			{ tool_calls: [call('replace_string_in_file', { filePath: 'hello.txt', oldString: 'hello', newString: 'updated' }, 'edit-1')] },
			{ tool_calls: [call('run_shell', { command: 'exit 1' }, 'failed-check')] },
			{ tool_calls: [call('run_shell', { command: 'printf "npm test passed\\n"' }, 'passed-check')] },
			{ tool_calls: [call('task_complete', { summary: 'Updated and verified hello.txt' }, 'complete-1')] },
		];
		json(res, messages[Math.min(turns++, messages.length - 1)]);
	});
	await writeFile(join(f.cwd, 'hello.txt'), 'hello');
	const mockJev = new URL('./fixtures/jev-decision-mock.mjs', import.meta.url).href;
	const result = await launch(f.cwd, ['--prompt', 'Update hello.txt and verify the change.', '--no-web-search'], {
		CUSTOM_LLM_URL: `${f.url}/chat`, CUSTOM_LLM_TOKEN: 'test-model-token', AGNI_JEV_API_KEY: 'test-jev-token', SHELL: '/bin/sh',
	}, ['--import', mockJev]).done;
	assert.equal(result.code, 0, result.stderr);
	assert.equal(await readFile(join(f.cwd, 'hello.txt'), 'utf8'), 'updated');
	const decisionRequests = f.requests.filter(request => request.path === '/api/alpha/decisions');
	assert.deepEqual(decisionRequests.map(request => request.body.state.command), [
		'exit 1',
		'printf "npm test passed\\n"',
	]);
	assert.ok(decisionRequests.every(request => request.authorization === 'Bearer test-jev-token'));
	const chatRequests = f.requests.filter(request => request.path === '/chat');
	assert.equal(chatRequests.length, 4);
	assert.ok(chatRequests.every(request => request.authorization === 'Bearer test-model-token'));
	const toolOutput = chatRequests.at(-1).body.messages.filter(message => message.role === 'tool').map(message => message.content);
	assert.ok(toolOutput.some(content => /^Exit code: 1\n/.test(content)));
	assert.ok(toolOutput.some(content => /^Exit code: 0\nnpm test passed/.test(content)));
});

test('a model token does not enable Jev shell review', async t => {
	const f = await fixture(t, (_path, _body, res) => json(res, { tool_calls: [call('run_shell', { command: 'pwd' })] }));
	const mockJev = new URL('./fixtures/jev-decision-mock.mjs', import.meta.url).href;
	const result = await launch(f.cwd, ['--prompt', 'Run pwd.', '--no-web-search'], {
		CUSTOM_LLM_URL: `${f.url}/chat`, CUSTOM_LLM_TOKEN: 'test-model-token',
	}, ['--import', mockJev]).done;
	assert.equal(result.code, 0, result.stderr);
	assert.match(result.stdout, /needs your explicit approval/);
	assert.deepEqual(f.requests.map(request => request.path), ['/chat']);
});

test('px0 launches the custom command and replays follow-up context', { skip: !process.env.PX0_BINARY, timeout: 15000 }, async t => {
	const f = await fixture(t, (_path, _body, res) => json(res, { content: 'Hello from CoreAgentHarness.' }));
	await writeFile(join(f.cwd, 'hello.txt'), 'hello');
	const child = spawn(process.env.PX0_BINARY, ['-no-open', '-no-lsp', '-no-update', '-no-telemetry', '-no-color', '-port', '0', '-agent', `${process.execPath} ${cli} --read-only --prompt {prompt}`, f.cwd], {
		cwd: f.cwd,
		env: { ...process.env, AGNI_LLM_URL: `${f.url}/chat`, AGNI_LLM_KEY: 'test', AGENTO11Y_ENDPOINT: '' },
		stdio: ['ignore', 'pipe', 'pipe'],
	});
	t.after(() => { child.kill('SIGTERM'); });
	const url = await new Promise((resolve, reject) => {
		let log = '';
		const timer = setTimeout(() => reject(new Error(`px0 did not start: ${log}`)), 5000);
		child.on('error', reject);
		child.stdout.on('data', data => {
			log += data;
			const match = log.match(/http:\/\/127\.0\.0\.1:\d+/);
			if (match) { clearTimeout(timer); resolve(match[0]); }
		});
		child.stderr.on('data', data => { log += data; });
	});
	const post = async (path, body) => {
		const res = await fetch(`${url}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', origin: url }, body: JSON.stringify(body) });
		assert.equal(res.status, 200, await res.clone().text());
		return res.json();
	};
	const created = await post('/api/threads/create', { path: 'hello.txt', l1: 1, l2: 1, message: 'What does this say?' });
	const idle = async count => {
		for (let i = 0; i < 100; i++) {
			const thread = await (await fetch(`${url}/api/threads/get?id=${created.id}`)).json();
			if (thread.turns?.length === count && !thread.turns.at(-1).running) { return thread; }
			await new Promise(resolve => setTimeout(resolve, 30));
		}
		throw new Error('px0 thread did not finish');
	};
	const first = await idle(1);
	assert.match(first.turns[0].reply, /Hello from CoreAgentHarness/);
	assert.ok(!first.turns[0].error, first.turns[0].error);
	await post('/api/threads/send', { id: created.id, message: 'What about a follow-up?' });
	await idle(2);
	assert.match(f.requests.at(-1).body.messages.at(-1).content, /What does this say\?/);
	assert.match(f.requests.at(-1).body.messages.at(-1).content, /What about a follow-up\?/);
});
