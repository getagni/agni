/* Copyright (c) Microsoft Corporation. Licensed under the MIT License. */
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { CORE_AGENT_DEFAULT_MODEL_ID } from './environment.js';
import { CoreAgentHarnessStopReason } from './harness/coreAgentHarnessTypes.js';
import { NativeAgentSession, shutdownNativeObservability } from './session.js';

export async function main(args: string[]): Promise<void> {
	const started = performance.now();
	let cwd = process.cwd();
	let model = CORE_AGENT_DEFAULT_MODEL_ID;
	let prompt = '';
	let readOnly = false;
	let checkStartup = false;
	try {
		for (let i = 0; i < args.length; i++) {
			const arg = args[i];
			if (arg === '--read-only') { readOnly = true; }
			else if (arg === '--check-startup') { checkStartup = true; }
			else if (arg === '--cwd' || arg === '--model' || arg === '--prompt') {
				const value = args[++i];
				if (value === undefined) { throw new Error(`Missing value for ${arg}`); }
				if (arg === '--cwd') { cwd = resolve(value); }
				else if (arg === '--model') { model = value; }
				else { prompt = value; }
			} else { throw new Error(`Unknown argument: ${arg}`); }
		}
		if (checkStartup) {
			console.log(JSON.stringify({ readyMs: performance.now(), hostSetupMs: performance.now() - started, rss: process.memoryUsage().rss }));
			return;
		}
		if (!prompt.trim()) { throw new Error('Provide --prompt PROMPT.'); }
		if (!process.env.CUSTOM_LLM_URL || !process.env.CUSTOM_LLM_TOKEN) { throw new Error('Set CUSTOM_LLM_URL and CUSTOM_LLM_TOKEN.'); }
		const session = new NativeAgentSession(randomUUID(), cwd);
		const cancel = () => session.cancel();
		process.once('SIGINT', cancel);
		process.once('SIGTERM', cancel);
		let cancelled = false;
		const markCancelled = () => { cancelled = true; };
		process.once('SIGINT', markCancelled);
		process.once('SIGTERM', markCancelled);
		try {
			const result = await session.run(prompt, model, readOnly, event => {
				if (event.type === 'questions') { process.stdout.write(event.questions.map(question => `\n${question.question}\n${question.choices.map((choice, i) => `${i + 1}. ${choice.label}${choice.description ? ` — ${choice.description}` : ''}`).join('\n')}\n`).join('')); }
				if (event.type === 'text' || event.type === 'notice') { process.stdout.write(event.text); }
			});
			process.stdout.write('\n');
			const reason = result.structuredOutcome?.stopReason;
			if (cancelled) { process.exitCode = 130; }
			else if (result.errorDetails || (reason !== CoreAgentHarnessStopReason.Completed && reason !== CoreAgentHarnessStopReason.CompletedVerified && reason !== CoreAgentHarnessStopReason.BlockedUserInput)) {
				console.error(result.errorDetails?.message ?? `Agent stopped: ${reason}`);
				process.exitCode = 1;
			}
		} finally {
			await shutdownNativeObservability();
			process.removeListener('SIGINT', cancel);
			process.removeListener('SIGTERM', cancel);
			process.removeListener('SIGINT', markCancelled);
			process.removeListener('SIGTERM', markCancelled);
		}
	} catch (error) {
		console.error(error instanceof Error ? error.message : String(error));
		process.exitCode = 1;
	}
}
