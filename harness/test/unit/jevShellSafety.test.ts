/* Copyright (c) Microsoft Corporation. Licensed under the MIT License. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CancellationToken } from '../../src/contracts.js';
import { checkShellCommandSafety } from '../../src/jevShellSafety.js';

function response(answer: unknown, ok = true): Response {
	return new Response(JSON.stringify({ answers: { safety: answer } }), { status: ok ? 200 : 503, headers: { 'content-type': 'application/json' } });
}

test('Jev approves only a high-confidence safe choice and sends a typed decision request', async () => {
	let request: { url: string; init?: RequestInit } | undefined;
	const result = await checkShellCommandSafety('git status', '/workspace', CancellationToken.None, 'test-key', async (input, init) => {
		request = { url: String(input), init };
		return response({ type: 'choice', choice: 'safe', probabilities: { safe: 0.96, unsafe: 0.04 } });
	});
	assert.equal(result.safe, true);
	assert.equal(request?.url, 'https://openrouter.ai/api/alpha/decisions');
	assert.equal((request?.init?.headers as Record<string, string>).Authorization, 'Bearer test-key');
	const body = JSON.parse(String(request?.init?.body));
	assert.equal(body.model, 'typesafe/jev-1.14');
	assert.equal(body.state.command, 'git status');
	assert.deepEqual(Object.keys(body.questions.safety.criteria), ['safe', 'unsafe']);
});

test('Jev blocks unsafe and uncertain classifications and fails closed on provider errors', async () => {
	const classify = (choice: string, safe: number, unsafe: number) => checkShellCommandSafety('rm -rf /', '/workspace', CancellationToken.None, 'test-key', async () => response({ type: 'choice', choice, probabilities: { safe, unsafe } }));
	assert.equal((await classify('unsafe', 0.01, 0.99)).safe, false);
	assert.equal((await classify('safe', 0.87, 0.13)).safe, true);
	assert.equal((await classify('safe', 0.84, 0.16)).safe, false);
	await assert.rejects(() => checkShellCommandSafety('echo hi', '/workspace', CancellationToken.None, 'test-key', async () => response({}, false)), /HTTP 503/);
	await assert.rejects(() => checkShellCommandSafety('echo hi', '/workspace', CancellationToken.None, '', async () => response({})), /API token/);
});
