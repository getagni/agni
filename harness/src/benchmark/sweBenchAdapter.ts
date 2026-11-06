/* Copyright (c) 2026 Agni. Licensed under the GNU Affero General Public License v3.0. */
import { spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { ICoreAgentHarnessResult } from '../harness/coreAgentHarnessRuntime.js';
import { CoreAgentHarnessStopReason } from '../harness/coreAgentHarnessTypes.js';
import { NativeAgentSession, NativeAgentEvent } from '../session.js';

/** A single SWE-bench task instance (Verified / Pro share this shape). */
export interface ISweBenchInstance {
	instance_id: string;
	repo: string;
	base_commit: string;
	problem_statement: string;
}

/** The SWE-bench evaluation record consumed by `swebench.harness.run_evaluation`. */
export interface ISweBenchPrediction {
	instance_id: string;
	model_name_or_path: string;
	model_patch: string;
	/** Agent outcome; only the SWE-bench evaluator can determine whether the patch passes. */
	run_status: 'ready_for_evaluation' | 'failed';
	stop_reason?: string;
	cancelled?: boolean;
}

/**
 * Captures the full working-tree diff for a checkout, including brand-new
 * (untracked) files the agent created. `git diff HEAD` alone omits untracked
 * files, so we stage everything with `git add -A` (which respects .gitignore),
 * diff the index against HEAD, then restore the index to its prior state so the
 * capture is repeatable and leaves no staged changes behind.
 */
export function collectModelPatch(cwd: string): string {
	const add = spawnSync('git', ['-C', cwd, 'add', '-A'], { encoding: 'utf8' });
	if (add.error) { throw add.error; }
	if (add.status !== 0) { throw new Error(`git add -A failed (${add.status}): ${add.stderr}`); }
	const result = spawnSync('git', ['-C', cwd, 'diff', '--cached'], { encoding: 'utf8' });
	// Unstage so a later capture / repeated run starts from a clean index again.
	spawnSync('git', ['-C', cwd, 'reset', '-q'], { encoding: 'utf8' });
	if (result.error) { throw result.error; }
	if (result.status !== 0) { throw new Error(`git diff --cached failed (${result.status}): ${result.stderr}`); }
	return result.stdout;
}

/** Result of preparing a SWE-bench checkout. */
export interface IPreparedCheckout {
	/** Resolved SHA the working tree is now sitting at. */
	head: string;
}

/**
 * Guarantees a clean, isolated working tree at exactly `baseCommit` before a
 * SWE-bench instance runs. When `reset` is true (the default for producing
 * runs), any edits left behind by a previous instance are discarded with
 * `git checkout -f <baseCommit>` + `git clean -fd`, so one task cannot
 * contaminate the next. The checkout is then verified to actually sit at
 * `baseCommit`; a mismatch throws so a silently-wrong run never starts.
 */
export function prepareSweBenchCheckout(cwd: string, baseCommit: string, reset: boolean): IPreparedCheckout {
	if (reset) {
		const checkout = spawnSync('git', ['-C', cwd, 'checkout', '-f', baseCommit], { encoding: 'utf8' });
		if (checkout.error) { throw checkout.error; }
		if (checkout.status !== 0) {
			throw new Error(`git checkout -f ${baseCommit} failed (${checkout.status}): ${checkout.stderr}. Ensure the commit is present in this clone.`);
		}
		const clean = spawnSync('git', ['-C', cwd, 'clean', '-fd'], { encoding: 'utf8' });
		if (clean.error) { throw clean.error; }
		if (clean.status !== 0) { throw new Error(`git clean -fd failed (${clean.status}): ${clean.stderr}`); }
	}
	const head = revParse(cwd, 'HEAD');
	const base = revParse(cwd, baseCommit);
	if (head !== base) {
		throw new Error(`Checkout at ${head} does not match base_commit ${baseCommit} (resolved ${base}). Prepare a clean checkout at base_commit before running.`);
	}
	return { head };
}

function revParse(cwd: string, ref: string): string {
	const result = spawnSync('git', ['-C', cwd, 'rev-parse', ref], { encoding: 'utf8' });
	if (result.error) { throw result.error; }
	if (result.status !== 0) { throw new Error(`git rev-parse ${ref} failed (${result.status}): ${result.stderr}`); }
	return result.stdout.trim();
}

export interface IRunSweBenchInstanceOptions {
	/** Directory of the already-checked-out repo at base_commit. */
	cwd: string;
	/** SWE-bench task instance. */
	instance: ISweBenchInstance;
	/** Model id passed to the harness. */
	model: string;
	/** Read-only mode (planning only, no edits). Defaults to false for patch-producing runs. */
	readOnly?: boolean;
	/** Headless run: askQuestions auto-answered, never pauses. Defaults to true. */
	autopilot?: boolean;
	/** Wall-clock budget in ms. Cancels the session when exceeded. */
	timeoutMs?: number;
	/** Progress sink; optional. */
	emit?: (event: NativeAgentEvent) => void;
	/** Factory for the session; defaults to NativeAgentSession. Useful for tests with a mock. */
	createSession?: (cwd: string) => { run(prompt: string, model: string, readOnly: boolean, emit: (event: NativeAgentEvent) => void, webSearchEnabled: boolean, autopilot: boolean): Promise<ICoreAgentHarnessResult>; cancel(): void };
	/**
	 * Reset the checkout to base_commit and discard leftovers from a previous
	 * instance before running. Defaults to true so one task cannot contaminate
	 * the next. Set false only when the caller has already prepared a verified
	 * clean checkout (e.g. a manual single-instance smoke run).
	 */
	resetCheckout?: boolean;
}

const COMPLETED_REASONS = new Set<CoreAgentHarnessStopReason>([
	CoreAgentHarnessStopReason.CompletedVerified,
]);

/** Runs a single SWE-bench instance and returns the prediction record. */
export async function runSweBenchInstance(options: IRunSweBenchInstanceOptions): Promise<ISweBenchPrediction> {
	const { cwd, instance, model, emit = () => {} } = options;
	const readOnly = options.readOnly ?? false;
	const autopilot = options.autopilot ?? true;
	const timeoutMs = options.timeoutMs;
	const resetCheckout = options.resetCheckout ?? true;
	const factory = options.createSession ?? (path => new NativeAgentSession(randomUUID(), path));
	const resolvedCwd = resolve(cwd);
	prepareSweBenchCheckout(resolvedCwd, instance.base_commit, resetCheckout);
	const session = factory(resolvedCwd);
	let cancelled = false;
	let timer: NodeJS.Timeout | undefined;
	if (timeoutMs && Number.isFinite(timeoutMs) && timeoutMs > 0) {
		timer = setTimeout(() => { cancelled = true; session.cancel(); }, timeoutMs);
	}
	try {
		const prompt = buildSweBenchPrompt(instance);
		const result = await session.run(prompt, model, readOnly, emit, false, autopilot);
		const stopReason = result.structuredOutcome?.stopReason;
		const model_patch = readOnly ? '' : collectModelPatch(resolvedCwd);
		return {
			instance_id: instance.instance_id,
			model_name_or_path: model,
			model_patch,
			run_status: !cancelled && !result.errorDetails && stopReason === CoreAgentHarnessStopReason.CompletedVerified && model_patch.length > 0
				? 'ready_for_evaluation' : 'failed',
			stop_reason: stopReason,
			cancelled,
		};
	} finally {
		if (timer) { clearTimeout(timer); }
	}
}

/** Loads a SWE-bench instance JSON file (single object or array). */
export async function loadSweBenchInstances(path: string): Promise<ISweBenchInstance[]> {
	const raw = await readFile(path, 'utf8');
	const parsed = JSON.parse(raw);
	const array = Array.isArray(parsed) ? parsed : [parsed];
	return array.map(item => normalizeInstance(item));
}

function normalizeInstance(value: Record<string, unknown>): ISweBenchInstance {
	const instance_id = typeof value.instance_id === 'string' ? value.instance_id : (typeof value.instanceId === 'string' ? value.instanceId : '');
	const repo = typeof value.repo === 'string' ? value.repo : '';
	const base_commit = typeof value.base_commit === 'string' ? value.base_commit : (typeof value.baseCommit === 'string' ? value.baseCommit : 'HEAD');
	const problem_statement = typeof value.problem_statement === 'string' ? value.problem_statement : (typeof value.problemStatement === 'string' ? value.problemStatement : '');
	if (!instance_id || !problem_statement) {
		throw new Error(`Invalid SWE-bench instance: missing instance_id or problem_statement.`);
	}
	return { instance_id, repo, base_commit, problem_statement };
}

/** Builds the prompt the agent receives for a SWE-bench task. */
export function buildSweBenchPrompt(instance: ISweBenchInstance): string {
	return [
		`You are working on the repository ${instance.repo} at commit ${instance.base_commit}.`,
		`A GitHub issue has been reported. Resolve it by editing files in the workspace.`,
		`Run the relevant tests to confirm your fix before finishing. Do not ask questions; work autonomously.`,
		`When done, call task_complete with a summary of the change.`,
		'',
		`## Issue: ${instance.instance_id}`,
		'',
		instance.problem_statement,
	].join('\n');
}

export const SWE_BENCH_COMPLETED_REASONS = COMPLETED_REASONS;
