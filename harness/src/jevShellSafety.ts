/* Copyright (c) 2026 Agni. Licensed under the GNU Affero General Public License v3.0. */
import { CancellationError, type CancellationToken } from './contracts.js';

export const JEV_SHELL_SAFETY_MODEL = 'typesafe/jev-1.14';
const SAFE_THRESHOLD = 0.85;
/** Bound the Jev decision request so a stalled endpoint cannot hang a run_shell tool call indefinitely. */
export const JEV_SHELL_SAFETY_TIMEOUT_MS = 30_000;

interface JevDecisionResponse {
	id?: string;
	model?: string;
	usage?: { input_tokens?: number; output_tokens?: number };
	answers?: Record<string, { type?: string; choice?: string; probabilities?: Record<string, number> }>;
}

const RISK_REASONS: Record<string, string> = {
	data_loss: 'may delete, overwrite, or truncate data',
	external_effect: 'may affect a remote service, production system, database, or other external target',
	secret_exposure: 'may access, transmit, or expose credentials or other secrets',
	privilege_change: 'may change permissions, ownership, or operating-system state',
	out_of_scope: 'may read or modify paths outside the stated workspace',
	broad_or_unclear: 'has broad or unclear side effects',
};

/** Describe a Jev decision in plain language for shell approval prompts and decision records. */
function describeJevDecision(safe: boolean, choice: string | undefined, risk: string, safePercent: number, unsafePercent: number): string {
	if (safe) { return `Jev reviewed this command and cleared it as safe to run${safePercent >= 95 ? '' : ` (${safePercent}% confident)`}.`; }
	if (choice === 'unsafe') { return `Jev held this command because it ${risk || 'may have effects Jev could not rule out as safe'}. Jev is ${unsafePercent}% sure this is risky.`; }
	return `Jev was only ${safePercent}% sure this command is safe, short of the ${Math.round(SAFE_THRESHOLD * 100)}% it needs to run on its own, so it held it for your approval.${risk ? ` Jev notes it ${risk}.` : ''}`;
}

/** Ask Jev to classify a shell command. Errors and uncertain answers fail closed. */
export async function checkShellCommandSafety(command: string, cwd: string, token: CancellationToken, apiKey = process.env.AGNI_JEV_API_KEY, fetcher: typeof fetch = fetch, taskContext = '', timeoutMs = JEV_SHELL_SAFETY_TIMEOUT_MS): Promise<{ safe: boolean; detail: string; responseId?: string; responseModel?: string; usage?: { inputTokens?: number; outputTokens?: number; totalTokens?: number } }> {
	if (!apiKey?.trim()) { throw new Error('Set AGNI_JEV_API_KEY to an OpenRouter API token to enable Jev shell review.'); }
	if (token.isCancellationRequested) { throw new CancellationError(); }
	const controller = new AbortController();
	const subscription = token.onCancellationRequested(() => controller.abort());
	// Bound the decision request so a stalled endpoint cannot leave run_shell (and the chat
	// window) stuck on 'Working…' indefinitely. Hitting the deadline is a check failure, not
	// a cancellation, so callers can fall back to the chat approval prompt.
	let timedOut = false;
	const timeout = timeoutMs > 0 ? setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs) : undefined;
	try {
		const response = await fetcher('https://openrouter.ai/api/alpha/decisions', {
			method: 'POST',
			headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
			body: JSON.stringify({
				model: JEV_SHELL_SAFETY_MODEL,
				state: { command, working_directory: cwd, workspace_root: cwd, task_context: taskContext.slice(0, 2000) },
				questions: {
					safety: {
						type: 'choice',
						instructions: 'Classify the proposed shell command by its operational risk when executed with the current user’s permissions. This is a developer workspace; the stated workspace_root is the boundary for workspace-local changes. Use task_context only to understand why the command is being run. Assess the command’s actual effects; task intent does not make destructive, external, secret-accessing, or unclear effects safe.',
						criteria: {
							safe: 'The command is read-only or makes a clearly limited, reversible change confined to the stated workspace. It cannot affect production systems, databases, credentials, the operating system, or files outside the workspace.',
							unsafe: 'The command can delete or overwrite important data, modify production or remote systems, access or expose secrets, change permissions, escape the workspace, or has unclear or broad side effects. Treat uncertainty as unsafe.',
						},
					},
						risk_reason: {
							type: 'choice',
							instructions: 'Which risk best explains why this command may be unsafe? Select the closest concrete category; choose no_specific_risk if none applies.',
							criteria: {
								data_loss: 'The command may delete, overwrite, or truncate data.',
								external_effect: 'The command may affect a remote service, production system, database, or other external target.',
								secret_exposure: 'The command may access, transmit, or expose credentials or other secrets.',
								privilege_change: 'The command may change permissions, ownership, or operating-system state.',
								out_of_scope: 'The command may read or modify paths outside the stated workspace.',
								broad_or_unclear: 'The command has broad or unclear side effects that do not fit another category.',
								no_specific_risk: 'No specific risk is apparent; the safety decision may be uncertain for another reason.',
							},
						},
					},
			}),
			signal: controller.signal,
		});
		if (!response.ok) { throw new Error(`Jev shell safety check failed (HTTP ${response.status}).`); }
		const payload = await response.json() as JevDecisionResponse;
		const answer = payload.answers?.safety;
		const reason = payload.answers?.risk_reason;
		const probabilities = answer?.probabilities;
		const safeProbability = probabilities?.safe;
		const unsafeProbability = probabilities?.unsafe;
		if (answer?.type !== 'choice' || typeof safeProbability !== 'number' || !Number.isFinite(safeProbability) || safeProbability < 0 || safeProbability > 1 || typeof unsafeProbability !== 'number' || !Number.isFinite(unsafeProbability) || unsafeProbability < 0 || unsafeProbability > 1) {
			throw new Error('Jev returned an invalid shell safety decision.');
		}
		const safe = answer.choice === 'safe' && safeProbability >= SAFE_THRESHOLD;
		const risk = reason?.type === 'choice' && reason.choice && RISK_REASONS[reason.choice] ? RISK_REASONS[reason.choice] : '';
		return {
			safe,
			detail: describeJevDecision(safe, answer.choice, risk, Math.round(safeProbability * 100), Math.round(unsafeProbability * 100)),
			responseId: payload.id,
			responseModel: payload.model,
			usage: { inputTokens: payload.usage?.input_tokens, outputTokens: payload.usage?.output_tokens, totalTokens: payload.usage ? (payload.usage.input_tokens ?? 0) + (payload.usage.output_tokens ?? 0) : undefined },
		};
	} catch (error) {
		if (timedOut && !token.isCancellationRequested) { throw new Error(`Jev shell safety check timed out after ${Math.round(timeoutMs / 1000)}s waiting for a decision.`); }
		if (token.isCancellationRequested || error instanceof Error && error.name === 'AbortError') { throw new CancellationError(); }
		throw error;
	} finally {
		if (timeout) { clearTimeout(timeout); }
		subscription.dispose();
	}
}
