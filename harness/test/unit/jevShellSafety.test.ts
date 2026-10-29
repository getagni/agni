/* Copyright (c) Microsoft Corporation. Licensed under the MIT License. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CancellationToken } from '../../src/contracts.js';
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

test('Jev returns its selected risk category as a concise explanation', async () => {
	const result = await checkShellCommandSafety('rm output.txt', '/workspace', CancellationToken.None, 'test-key', async () => response(
		{ type: 'choice', choice: 'unsafe', probabilities: { safe: 0.02, unsafe: 0.98 } }, true,
		{ type: 'choice', choice: 'data_loss', probabilities: { data_loss: 0.98 } },
	));
	assert.match(result.detail, /It may delete, overwrite, or truncate data/);
});
