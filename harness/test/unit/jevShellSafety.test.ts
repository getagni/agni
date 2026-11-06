/* Copyright (c) 2026 Agni. Licensed under the GNU Affero General Public License v3.0. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CancellationToken, CancellationError, CancellationTokenSource } from '../../src/contracts.js';
import { checkShellCommandSafety } from '../../src/jevShellSafety.js';

function response(answer: unknown, ok = true, riskReason?: unknown): Response {
	return new Response(JSON.stringify({ answers: { safety: answer, ...(riskReason ? { risk_reason: riskReason } : {}) } }), { status: ok ? 200 : 503, headers: { 'content-type': 'application/json' } });
}

test('Jev approves only a high-confidence safe choice and sends a typed decision request', async () => {
	let request: { url: string; init?: RequestInit } | undefined;
	const result = await checkShellCommandSafety('git status', '/workspace', CancellationToken.None, 'test-key', async (input, init) => {
		request = { url: String(input), init };
		return response({ type: 'choice', choice: 'safe', probabilities: { safe: 0.96, unsafe: 0.04 } });
	}, 'Run the project tests.');
	assert.equal(result.safe, true);
	assert.equal(request?.url, 'https://openrouter.ai/api/alpha/decisions');
	assert.equal((request?.init?.headers as Record<string, string>).Authorization, 'Bearer test-key');
	const body = JSON.parse(String(request?.init?.body));
	assert.equal(body.model, 'typesafe/jev-1.14');
	assert.equal(body.state.command, 'git status');
	assert.equal(body.state.workspace_root, '/workspace');
	assert.equal(body.state.task_context, 'Run the project tests.');
	assert.deepEqual(Object.keys(body.questions.safety.criteria), ['safe', 'unsafe']);
	assert.deepEqual(Object.keys(body.questions), ['safety', 'risk_reason']);
});

test('Jev blocks unsafe and uncertain classifications and fails closed on provider errors', async () => {
	const classify = (choice: string, safe: number, unsafe: number) => checkShellCommandSafety('rm -rf /', '/workspace', CancellationToken.None, 'test-key', async () => response({ type: 'choice', choice, probabilities: { safe, unsafe } }));
	assert.equal((await classify('unsafe', 0.01, 0.99)).safe, false);
	assert.equal((await classify('safe', 0.87, 0.13)).safe, true);
	assert.equal((await classify('safe', 0.84, 0.16)).safe, false);
	await assert.rejects(() => checkShellCommandSafety('echo hi', '/workspace', CancellationToken.None, 'test-key', async () => response({}, false)), /HTTP 503/);
	await assert.rejects(() => checkShellCommandSafety('echo hi', '/workspace', CancellationToken.None, '', async () => response({})), /API token/);
});

test('Jev returns a human-readable risk explanation and confidence in its details', async () => {
	const result = await checkShellCommandSafety('rm output.txt', '/workspace', CancellationToken.None, 'test-key', async () => response(
		{ type: 'choice', choice: 'unsafe', probabilities: { safe: 0.02, unsafe: 0.98 } }, true,
		{ type: 'choice', choice: 'data_loss', probabilities: { data_loss: 0.98 } },
	));
	assert.equal(result.safe, false);
	assert.match(result.detail, /held this command because it may delete, overwrite, or truncate data/);
	assert.match(result.detail, /98% sure this is risky/);
});

test('Jev clears confident safe commands and holds uncertain ones in plain language', async () => {
	const cleared = await checkShellCommandSafety('git status', '/workspace', CancellationToken.None, 'test-key', async () => response(
		{ type: 'choice', choice: 'safe', probabilities: { safe: 0.88, unsafe: 0.12 } }));
	assert.equal(cleared.safe, true);
	assert.match(cleared.detail, /cleared it as safe to run \(88% confident\)/);

	const borderline = await checkShellCommandSafety('npm pack', '/workspace', CancellationToken.None, 'test-key', async () => response(
		{ type: 'choice', choice: 'safe', probabilities: { safe: 0.7, unsafe: 0.3 } }, true,
		{ type: 'choice', choice: 'broad_or_unclear', probabilities: { broad_or_unclear: 0.9 } }));
	assert.equal(borderline.safe, false);
	assert.match(borderline.detail, /only 70% sure this command is safe/);
	assert.match(borderline.detail, /85% it needs to run on its own/);
	assert.match(borderline.detail, /Jev notes it has broad or unclear side effects/);
});

test('Jev shell safety check aborts a stalled decision request and reports the timeout', async () => {
	// A fetcher that honors AbortSignal but never resolves: before the fix this hung forever.
	const stalled: typeof fetch = (_input, init) => new Promise<Response>((_resolve, reject) => {
		init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
	});
	await assert.rejects(() => checkShellCommandSafety('npm pack', '/workspace', CancellationToken.None, 'test-key', stalled, '', 25), /Jev shell safety check timed out/);
});

test('Jev timeout still yields a CancellationError when the user cancelled the task', async () => {
	const stalled: typeof fetch = (_input, init) => new Promise<Response>((_resolve, reject) => {
		init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
	});
	const source = new CancellationTokenSource();
	const pending = checkShellCommandSafety('npm pack', '/workspace', source.token, 'test-key', stalled, '', 60_000);
	await new Promise(resolve => setTimeout(resolve, 5));
	source.cancel();
	await assert.rejects(pending, (error: unknown) => error instanceof CancellationError);
});
