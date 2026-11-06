/* Copyright (c) 2026 Agni. Licensed under the GNU Affero General Public License v3.0. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NativeAgentSession } from '../../src/session.js';
import { CORE_AGENT_IMAGE_MODEL_ID } from '../../src/environment.js';
import {
	registerCoreAgentAgento11yRuntime,
	shutdownCoreAgentAgento11y,
	type ICoreAgentAgento11yGeneration,
	type ICoreAgentAgento11yGenerationComplete,
	type ICoreAgentAgento11yGenerationStart,
	type ICoreAgentAgento11ySession,
	type ICoreAgentAgento11yRuntime,
} from '../../src/harness/coreAgentAgento11y.js';

interface CapturedGeneration {
	start: ICoreAgentAgento11yGenerationStart;
	completed?: ICoreAgentAgento11yGenerationComplete;
	noteFirstTokenCalls: number;
}

/** Records generations started and completed against the image (qwen) session. */
function createRecordingImageRuntime(): { runtime: ICoreAgentAgento11yRuntime; generations: CapturedGeneration[] } {
	const generations: CapturedGeneration[] = [];
	const runtime: ICoreAgentAgento11yRuntime = {
		createSession: () => {
			const session: ICoreAgentAgento11ySession = {
				startGeneration: (start: ICoreAgentAgento11yGenerationStart): ICoreAgentAgento11yGeneration => {
					const captured: CapturedGeneration = { start, noteFirstTokenCalls: 0 };
					generations.push(captured);
					return {
						id: `gen-${generations.length}`,
						noteFirstToken: () => { captured.noteFirstTokenCalls++; },
						complete: (result: ICoreAgentAgento11yGenerationComplete) => { captured.completed = result; },
					};
				},
				startTool: () => ({ complete: () => {} }),
				endIteration: () => {},
				flush: () => Promise.resolve(),
			};
			return session;
		},
	};
	return { runtime, generations };
}

test('the qwen image model call is registered as an agento11y generation', async t => {
	const cwd = await mkdtemp(join(tmpdir(), 'core-agent-image-agento11y-'));
	t.after(() => rm(cwd, { recursive: true, force: true }));

	const previousUrl = process.env.CUSTOM_LLM_URL;
	const previousToken = process.env.CUSTOM_LLM_TOKEN;
	const previousShell = process.env.SHELL;
	const requestsByModel = new Map<string, number>();
	const server = createServer(async (_req, res) => {
		let body = '';
		for await (const chunk of _req) { body += chunk; }
		const parsed = body ? JSON.parse(body) as { model?: string } : {};
		const model = parsed.model ?? '';
		requestsByModel.set(model, (requestsByModel.get(model) ?? 0) + 1);
		// Reply with a plain (non-streaming) JSON completion.
		res.writeHead(200, { 'content-type': 'application/json' });
		res.end(JSON.stringify({
			id: 'resp-1',
			model,
			choices: [{ message: { content: model === CORE_AGENT_IMAGE_MODEL_ID ? 'A red box on a desk.' : 'Done.' } }],
			usage: { prompt_tokens: 4, completion_tokens: 2, total_tokens: 6 },
		}));
	});
	await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
	const { port } = server.address() as { port: number };
	t.after(() => new Promise<void>(resolve => server.close(() => resolve())));

	process.env.CUSTOM_LLM_URL = `http://127.0.0.1:${port}`;
	process.env.CUSTOM_LLM_TOKEN = 'test-token';
	process.env.SHELL = '/bin/sh';

	const { runtime, generations } = createRecordingImageRuntime();
	registerCoreAgentAgento11yRuntime(runtime);

	const session = new NativeAgentSession('image-session', cwd);
	try {
		await session.run(
			'What is in this picture?',
			'z-ai/glm-5.3',
			true,
			() => {},
			false,
			false,
			undefined,
			[{ mimeType: 'image/png', data: 'iVBORw0KGgo=' }],
		);
	} finally {
		if (previousUrl === undefined) { delete process.env.CUSTOM_LLM_URL; } else { process.env.CUSTOM_LLM_URL = previousUrl; }
		if (previousToken === undefined) { delete process.env.CUSTOM_LLM_TOKEN; } else { process.env.CUSTOM_LLM_TOKEN = previousToken; }
		if (previousShell === undefined) { delete process.env.SHELL; } else { process.env.SHELL = previousShell; }
		await shutdownCoreAgentAgento11y().catch(() => {});
		registerCoreAgentAgento11yRuntime(undefined);
	}

	// The image model was actually called once.
	assert.equal(requestsByModel.get(CORE_AGENT_IMAGE_MODEL_ID), 1, 'the qwen image model was called');

	// At least one generation was registered for the qwen model and completed.
	const qwenGenerations = generations.filter(gen => gen.start.modelName === CORE_AGENT_IMAGE_MODEL_ID);
	assert.ok(qwenGenerations.length >= 1, 'a generation was registered for the qwen image model');
	const qwen = qwenGenerations[0];
	assert.equal(qwen.start.tags?.call_type, 'image_analysis', 'the qwen generation carried the image_analysis call type tag');
	assert.ok(qwen.completed, 'the qwen generation was completed');
	assert.equal(qwen.completed?.stopReason, 'completed');
	assert.ok(qwen.completed?.responseText, 'the qwen generation captured analysis text');
	assert.ok(qwen.noteFirstTokenCalls > 0, 'first token was noted for the qwen generation');
});
