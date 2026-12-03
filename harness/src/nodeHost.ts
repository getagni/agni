/* Copyright (c) 2026 Agni. Licensed under the GNU Affero General Public License v3.0. */
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { CORE_AGENT_DEFAULT_MODEL_ID, hasCustomLlmCredentials } from './environment.js';
import { CoreAgentHarnessStopReason } from './harness/coreAgentHarnessTypes.js';
import { NativeAgentSession, shutdownNativeObservability } from './session.js';
import { loadSweBenchInstances, runSweBenchInstance, type ISweBenchPrediction } from './benchmark/sweBenchAdapter.js';

export async function main(args: string[]): Promise<void> {
	const started = performance.now();
	let cwd = process.cwd();
	let model = process.env.AGNI_LLM_MODEL?.trim() || CORE_AGENT_DEFAULT_MODEL_ID;
	let prompt = '';
	let readOnly = false;
	let autopilot = false;
	let webSearchEnabled = true;
	let checkStartup = false;
	let disposableCheckout = false;
	let sweBenchInstance: string | undefined;
	let sweBenchOutput: string | undefined;
	let timeoutMs: number | undefined;
	try {
		for (let i = 0; i < args.length; i++) {
			const arg = args[i];
			if (arg === '--read-only') { readOnly = true; }
			else if (arg === '--autopilot') { autopilot = true; }
			else if (arg === '--no-web-search') { webSearchEnabled = false; }
			else if (arg === '--check-startup') { checkStartup = true; }
			else if (arg === '--disposable-checkout') { disposableCheckout = true; }
			else if (arg === '--cwd' || arg === '--model' || arg === '--prompt' || arg === '--swebench-instance' || arg === '--swebench-output' || arg === '--timeout-ms') {
				const value = args[++i];
				if (value === undefined) { throw new Error(`Missing value for ${arg}`); }
				if (arg === '--cwd') { cwd = resolve(value); }
				else if (arg === '--model') { model = value; }
				else if (arg === '--prompt') { prompt = value; }
				else if (arg === '--swebench-instance') { sweBenchInstance = value; }
				else if (arg === '--swebench-output') { sweBenchOutput = value; }
				else if (arg === '--timeout-ms') { timeoutMs = Number(value); }
			} else { throw new Error(`Unknown argument: ${arg}`); }
		}
		if (checkStartup) {
			console.log(JSON.stringify({ readyMs: performance.now(), hostSetupMs: performance.now() - started, rss: process.memoryUsage().rss }));
			return;
		}
		if (sweBenchInstance) {
			if (!disposableCheckout) { throw new Error('SWE-bench can reset and clean its checkout. Use a disposable checkout and pass --disposable-checkout.'); }
			if (!hasCustomLlmCredentials()) { throw new Error('Set AGNI_LLM_URL and AGNI_LLM_KEY.'); }
			const instances = await loadSweBenchInstances(resolve(sweBenchInstance));
			const predictions: ISweBenchPrediction[] = [];
			for (const instance of instances) {
				const prediction = await runSweBenchInstance({ cwd, instance, model, readOnly, autopilot: true, timeoutMs, emit: event => {
					if (event.type === 'text' || event.type === 'notice') { process.stderr.write(event.text); }
				} });
				predictions.push(prediction);
				process.stderr.write(`\n[swebench] ${instance.instance_id}: status=${prediction.run_status} stop=${prediction.stop_reason ?? 'unknown'} patch=${prediction.model_patch.length} bytes\n`);
			}
			const json = JSON.stringify(predictions, null, 2);
			if (sweBenchOutput) { await writeFile(resolve(sweBenchOutput), json); }
			else { process.stdout.write(json); }
			if (predictions.some(prediction => prediction.run_status === 'failed')) { process.exitCode = 1; }
			return;
		}
		if (!prompt.trim()) { throw new Error('Provide --prompt PROMPT.'); }
		if (!hasCustomLlmCredentials()) { throw new Error('Set AGNI_LLM_URL and AGNI_LLM_KEY.'); }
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
			}, webSearchEnabled, autopilot);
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
