/* Copyright (c) Microsoft Corporation. Licensed under the MIT License. */
import { CancellationError, type CancellationToken } from './contracts.js';

export const JEV_SHELL_SAFETY_MODEL = 'typesafe/jev-1.14';
const SAFE_THRESHOLD = 0.85;

interface JevDecisionResponse {
	id?: string;
	model?: string;
	usage?: { input_tokens?: number; output_tokens?: number };
	answers?: Record<string, { type?: string; choice?: string; probabilities?: Record<string, number> }>;
}

/** Ask Jev to classify a shell command. Errors and uncertain answers fail closed. */
export async function checkShellCommandSafety(command: string, cwd: string, token: CancellationToken, apiKey = process.env.CUSTOM_LLM_TOKEN, fetcher: typeof fetch = fetch): Promise<{ safe: boolean; detail: string; responseId?: string; responseModel?: string; usage?: { inputTokens?: number; outputTokens?: number; totalTokens?: number } }> {
	if (!apiKey) { throw new Error('Configure the model API token in Settings to enable Jev shell safety checks.'); }
	if (token.isCancellationRequested) { throw new CancellationError(); }
	const controller = new AbortController();
	const subscription = token.onCancellationRequested(() => controller.abort());
	try {
		const response = await fetcher('https://openrouter.ai/api/alpha/decisions', {
			method: 'POST',
			headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
			body: JSON.stringify({
				model: JEV_SHELL_SAFETY_MODEL,
				state: { command, working_directory: cwd },
				questions: {
					safety: {
						type: 'choice',
						instructions: 'Classify the proposed shell command by its operational risk when executed with the current user’s permissions in the stated working directory.',
						criteria: {
							safe: 'The command is read-only or makes a clearly limited, reversible change confined to the stated workspace. It cannot affect production systems, databases, credentials, the operating system, or files outside the workspace.',
							unsafe: 'The command can delete or overwrite important data, modify production or remote systems, access or expose secrets, change permissions, escape the workspace, or has unclear or broad side effects. Treat uncertainty as unsafe.',
						},
					},
				},
			}),
			signal: controller.signal,
		});
		if (!response.ok) { throw new Error(`Jev shell safety check failed (HTTP ${response.status}).`); }
		const payload = await response.json() as JevDecisionResponse;
		const answer = payload.answers?.safety;
		const probabilities = answer?.probabilities;
		const safeProbability = probabilities?.safe;
		const unsafeProbability = probabilities?.unsafe;
		if (answer?.type !== 'choice' || typeof safeProbability !== 'number' || !Number.isFinite(safeProbability) || safeProbability < 0 || safeProbability > 1 || typeof unsafeProbability !== 'number' || !Number.isFinite(unsafeProbability) || unsafeProbability < 0 || unsafeProbability > 1) {
			throw new Error('Jev returned an invalid shell safety decision.');
		}
		const safe = answer.choice === 'safe' && safeProbability >= SAFE_THRESHOLD;
		return {
			safe,
			detail: `Jev classified this command as ${answer.choice ?? 'uncertain'} (safe probability ${safeProbability.toFixed(2)}, unsafe probability ${unsafeProbability.toFixed(2)}).`,
			responseId: payload.id,
			responseModel: payload.model,
			usage: { inputTokens: payload.usage?.input_tokens, outputTokens: payload.usage?.output_tokens, totalTokens: payload.usage ? (payload.usage.input_tokens ?? 0) + (payload.usage.output_tokens ?? 0) : undefined },
		};
	} catch (error) {
		if (token.isCancellationRequested || error instanceof Error && error.name === 'AbortError') { throw new CancellationError(); }
		throw error;
	} finally {
		subscription.dispose();
	}
}
