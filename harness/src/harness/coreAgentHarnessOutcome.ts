/* Copyright (c) 2026 Agni. Licensed under the GNU Affero General Public License v3.0. */
import { hashToolParameters } from './coreAgentHarnessCircuitBreaker.js';
import {
	CoreAgentHarnessStopReason,
	CoreAgentMissionTerminalState,
	ICoreAgentHarnessError,
	ICoreAgentHarnessIterationLog,
	ICoreAgentHarnessMutation,
	ICoreAgentHarnessStructuredOutcome,
	ICoreAgentNormalizedCall,
	ICoreAgentVerificationEvidence,
} from './coreAgentHarnessTypes.js';

export function signatureForToolCall(name: string, parameters: Record<string, unknown>): string {
	return `${name}:${hashToolParameters(parameters)}`;
}

export function computeDuplicateCallRate(calls: readonly ICoreAgentNormalizedCall[]): number {
	if (calls.length === 0) {
		return 0;
	}
	const seen = new Set<string>();
	let duplicates = 0;
	for (const call of calls) {
		if (seen.has(call.signature)) {
			duplicates++;
		} else {
			seen.add(call.signature);
		}
	}
	return duplicates / calls.length;
}

export function summarizeStructuredOutcome(outcome: ICoreAgentHarnessStructuredOutcome): string {
	return [
		`stop=${outcome.stopReason}`,
		`iterations=${outcome.iterations}`,
		`batches=${outcome.batches}`,
		`calls=${outcome.normalizedCalls.length}`,
		`dupes=${outcome.duplicateCallRate.toFixed(2)}`,
		`errors=${outcome.errors.length}`,
		`elapsedMs=${outcome.elapsedMs}`,
		`tokens~=${outcome.approximateContextTokens}`,
		`mutations=${outcome.mutations.length}`,
		`evidence=${outcome.verificationEvidence.length}`,
		outcome.terminalState ? `terminal=${outcome.terminalState}` : undefined,
	].filter(Boolean).join(' ');
}

export class CoreAgentHarnessOutcomeCollector {

	private readonly _startedAt = Date.now();
	private readonly _calls: ICoreAgentNormalizedCall[] = [];
	private readonly _errors: ICoreAgentHarnessError[] = [];
	private readonly _mutations: ICoreAgentHarnessMutation[] = [];
	private readonly _evidence: ICoreAgentVerificationEvidence[] = [];
	private readonly _trace: ICoreAgentHarnessIterationLog[] = [];
	private _batches = 0;
	private _approximateContextTokens = 0;
	private _terminalState: CoreAgentMissionTerminalState | undefined;

	get iterationCount(): number {
		return this._trace.length;
	}

	get trace(): readonly ICoreAgentHarnessIterationLog[] {
		return this._trace;
	}

	addIteration(entry: ICoreAgentHarnessIterationLog): void {
		this._trace.push(entry);
		if (entry.toolCalls.length > 0) {
			this._batches++;
		}
	}

	addNormalizedCall(call: ICoreAgentNormalizedCall): void {
		this._calls.push(call);
	}

	addError(error: ICoreAgentHarnessError): void {
		this._errors.push(error);
	}

	addMutation(mutation: ICoreAgentHarnessMutation): void {
		this._mutations.push(mutation);
	}

	addEvidence(evidence: ICoreAgentVerificationEvidence): void {
		this._evidence.push(evidence);
	}

	setApproximateContextTokens(tokens: number): void {
		this._approximateContextTokens = Math.max(this._approximateContextTokens, tokens);
	}

	setTerminalState(state: CoreAgentMissionTerminalState | undefined): void {
		this._terminalState = state;
	}

	finish(stopReason: CoreAgentHarnessStopReason): ICoreAgentHarnessStructuredOutcome {
		return {
			stopReason,
			iterations: this._trace.length,
			batches: this._batches,
			normalizedCalls: this._calls.slice(),
			duplicateCallRate: computeDuplicateCallRate(this._calls),
			errors: this._errors.slice(),
			elapsedMs: Date.now() - this._startedAt,
			approximateContextTokens: this._approximateContextTokens,
			mutations: this._mutations.slice(),
			verificationEvidence: this._evidence.slice(),
			iterationTrace: this._trace.slice(),
			terminalState: this._terminalState,
		};
	}
}
