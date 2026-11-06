/* Copyright (c) 2026 Agni. Licensed under the GNU Affero General Public License v3.0. */
import { CORE_AGENT_STALL_NO_PROGRESS_LIMIT, CORE_AGENT_STALL_THRASH_LIMIT } from '../coreAgentConstants.js';
import { computeToolFailureSignature, hashToolParameters } from './coreAgentHarnessCircuitBreaker.js';

export type CoreAgentStallAction = 'none' | 'think' | 'ask';

export interface ICoreAgentStallRecord {
	readonly toolName: string;
	readonly parameters: Record<string, unknown>;
	readonly resultPreview: string;
	readonly isError: boolean;
	readonly novelHash: boolean;
	readonly mutating: boolean;
	readonly verification: boolean;
	readonly isReadSearch: boolean;
	readonly isAskQuestions: boolean;
}

export class CoreAgentStallDetector {

	private readonly _recentSignatures: string[] = [];
	private _noProgress = 0;
	private _consecutiveSameSuccess = 0;
	private _lastSuccessSignature: string | undefined;
	private _lastVerificationSignature: string | undefined;
	private _thrash = 0;
	private _thinkConsumed = false;
	private readonly _duplicateLimit: number;
	private readonly _sameSuccessLimit: number;
	private readonly _thrashLimit: number;
	private readonly _enableThrash: boolean;

	constructor(options: {
		duplicateLimit?: number;
		sameSuccessLimit?: number;
		thrashLimit?: number;
		enableThrash?: boolean;
	} = {}) {
		this._duplicateLimit = options.duplicateLimit ?? CORE_AGENT_STALL_NO_PROGRESS_LIMIT;
		this._sameSuccessLimit = options.sameSuccessLimit ?? CORE_AGENT_STALL_NO_PROGRESS_LIMIT;
		this._thrashLimit = options.thrashLimit ?? CORE_AGENT_STALL_THRASH_LIMIT;
		this._enableThrash = options.enableThrash === true;
	}

	record(options: ICoreAgentStallRecord): CoreAgentStallAction {
		if (options.mutating && !options.isError) {
			this.resetEpisode();
			return 'none';
		}
		if (options.verification && !options.isError) {
			const signature = `${options.toolName}:${hashToolParameters(options.parameters)}`;
			if (signature !== this._lastVerificationSignature) {
				this._lastVerificationSignature = signature;
				this.resetEpisode();
				this._lastVerificationSignature = signature;
				return 'none';
			}
		}

		const signature = `${options.toolName}:${hashToolParameters(options.parameters)}`;
		this._recentSignatures.push(signature);
		if (this._recentSignatures.length > 12) {
			this._recentSignatures.shift();
		}

		if (options.novelHash) {
			this._noProgress = 0;
		} else {
			this._noProgress++;
		}

		if (options.isError) {
			this._consecutiveSameSuccess = 0;
			this._lastSuccessSignature = undefined;
			this._thrash = 0;
		} else if (signature === this._lastSuccessSignature) {
			this._consecutiveSameSuccess++;
		} else {
			this._lastSuccessSignature = signature;
			this._consecutiveSameSuccess = 1;
		}

		if (this._enableThrash && options.isReadSearch && !options.isError) {
			this._thrash++;
		} else if (!options.isError && (options.mutating || options.isAskQuestions || !options.isReadSearch)) {
			this._thrash = 0;
		}

		const stallTick = this._noProgress >= this._duplicateLimit
			|| this._consecutiveSameSuccess >= this._sameSuccessLimit
			|| this._isAlternatingLoop()
			|| (this._enableThrash && this._thrash >= this._thrashLimit);

		if (!stallTick) {
			return 'none';
		}
		return this._thinkConsumed ? 'ask' : 'think';
	}

	noteThinkSent(): void {
		this._thinkConsumed = true;
	}

	resetEpisode(): void {
		this._recentSignatures.length = 0;
		this._noProgress = 0;
		this._consecutiveSameSuccess = 0;
		this._lastSuccessSignature = undefined;
		this._thrash = 0;
		this._thinkConsumed = false;
	}

	get thinkConsumed(): boolean {
		return this._thinkConsumed;
	}

	get noProgressCount(): number {
		return this._noProgress;
	}

	private _isAlternatingLoop(): boolean {
		if (this._recentSignatures.length < 4) {
			return false;
		}
		const tail = this._recentSignatures.slice(-4);
		return tail[0] === tail[2] && tail[1] === tail[3] && tail[0] !== tail[1];
	}
}

export { computeToolFailureSignature };
