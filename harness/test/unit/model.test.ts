/* Copyright (c) 2026 Agni. Licensed under the GNU Affero General Public License v3.0. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CancellationToken, type AgentMessage } from '../../src/contracts.js';
import { sendChatRequest } from '../../src/model.js';

test('a terminal SSE chunk completes without waiting for the body cancellation handshake', async () => {
	const previousFetch = globalThis.fetch;
	const previousUrl = process.env.CUSTOM_LLM_URL;
	const previousToken = process.env.CUSTOM_LLM_TOKEN;
	process.env.CUSTOM_LLM_URL = 'https://model.example/chat';
	process.env.CUSTOM_LLM_TOKEN = 'test-token';
	globalThis.fetch = async () => new Response(new ReadableStream<Uint8Array>({
		start(controller) {
			controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ choices: [{ delta: { content: 'finished' }, finish_reason: 'stop' }] })}\n\n`));
		},
		cancel() { return new Promise<void>(() => {}); },
	}), { headers: { 'content-type': 'text/event-stream' } });
	try {
		const response = await sendChatRequest('test-model', [] as AgentMessage[], {}, CancellationToken.None);
		const parts = [];
		for await (const part of response.stream) { parts.push(part); }
		assert.deepEqual(parts, [{ type: 'text', value: 'finished' }]);
	} finally {
		globalThis.fetch = previousFetch;
		if (previousUrl === undefined) { delete process.env.CUSTOM_LLM_URL; } else { process.env.CUSTOM_LLM_URL = previousUrl; }
		if (previousToken === undefined) { delete process.env.CUSTOM_LLM_TOKEN; } else { process.env.CUSTOM_LLM_TOKEN = previousToken; }
	}
});

test('a [DONE] sentinel without a trailing newline completes an open SSE stream', async () => {
	const previousFetch = globalThis.fetch;
	const previousUrl = process.env.CUSTOM_LLM_URL;
	const previousToken = process.env.CUSTOM_LLM_TOKEN;
	process.env.CUSTOM_LLM_URL = 'https://model.example/chat';
	process.env.CUSTOM_LLM_TOKEN = 'test-token';
	globalThis.fetch = async () => new Response(new ReadableStream<Uint8Array>({
		start(controller) { controller.enqueue(new TextEncoder().encode('data: [DONE]')); },
		cancel() { return new Promise<void>(() => {}); },
	}), { headers: { 'content-type': 'text/event-stream' } });
	try {
		const response = await sendChatRequest('test-model', [] as AgentMessage[], {}, CancellationToken.None);
		const parts = [];
		for await (const part of response.stream) { parts.push(part); }
		assert.deepEqual(parts, []);
	} finally {
		globalThis.fetch = previousFetch;
		if (previousUrl === undefined) { delete process.env.CUSTOM_LLM_URL; } else { process.env.CUSTOM_LLM_URL = previousUrl; }
		if (previousToken === undefined) { delete process.env.CUSTOM_LLM_TOKEN; } else { process.env.CUSTOM_LLM_TOKEN = previousToken; }
	}
});

test('a transient model connection failure is retried before the response starts', async () => {
	const previousFetch = globalThis.fetch;
	const previousUrl = process.env.CUSTOM_LLM_URL;
	const previousToken = process.env.CUSTOM_LLM_TOKEN;
	let attempts = 0;
	process.env.CUSTOM_LLM_URL = 'https://model.example/chat';
	process.env.CUSTOM_LLM_TOKEN = 'test-token';
	globalThis.fetch = async () => {
		attempts++;
		if (attempts === 1) { throw new TypeError('fetch failed'); }
		return new Response(JSON.stringify({ choices: [{ message: { content: 'recovered' } }] }), { headers: { 'content-type': 'application/json' } });
	};
	try {
		const response = await sendChatRequest('test-model', [] as AgentMessage[], {}, CancellationToken.None);
		const parts = [];
		for await (const part of response.stream) { parts.push(part); }
		assert.equal(attempts, 2);
		assert.deepEqual(parts, [{ type: 'text', value: 'recovered' }]);
	} finally {
		globalThis.fetch = previousFetch;
		if (previousUrl === undefined) { delete process.env.CUSTOM_LLM_URL; } else { process.env.CUSTOM_LLM_URL = previousUrl; }
		if (previousToken === undefined) { delete process.env.CUSTOM_LLM_TOKEN; } else { process.env.CUSTOM_LLM_TOKEN = previousToken; }
	}
});
