import { computeToolFailureSignature, hashToolParameters } from './coreAgentHarnessCircuitBreaker.js';

export type CoreAgentStallAction = 'none' | 'refocus' | 'replan' | 'stuck';

export class CoreAgentStallDetector {

	private readonly _recentSignatures: string[] = [];
	private readonly _recentHashes: string[] = [];
	private readonly _successCounts = new Map<string, number>();
	private _noProgress = 0;

	constructor(
		private readonly _refocusAfter: number,
		private readonly _replanAfter: number,
		private readonly _stuckAfter: number,
	) { }

	record(options: {
		readonly toolName: string;
		readonly parameters: Record<string, unknown>;
		readonly resultPreview: string;
		readonly isError: boolean;
		readonly madeProgress: boolean;
	}): CoreAgentStallAction {
		const signature = `${options.toolName}:${hashToolParameters(options.parameters)}`;
		const resultHash = `${signature}:${options.resultPreview.slice(0, 80)}`;
		this._recentSignatures.push(signature);
		this._recentHashes.push(resultHash);
		if (this._recentSignatures.length > 12) {
			this._recentSignatures.shift();
			this._recentHashes.shift();
		}

		if (!options.isError) {
			this._successCounts.set(signature, (this._successCounts.get(signature) ?? 0) + 1);
		}

		if (options.madeProgress) {
			this._noProgress = 0;
		} else {
			this._noProgress++;
		}

		if (this._noProgress >= this._stuckAfter || this._isAlternatingLoop() || this._repeatedSameSuccess(signature)) {
			return 'stuck';
		}
		if (this._noProgress >= this._replanAfter) {
			return 'replan';
		}
		if (this._noProgress >= this._refocusAfter) {
			return 'refocus';
		}
		return 'none';
	}

	get noProgressCount(): number {
		return this._noProgress;
	}

	private _repeatedSameSuccess(signature: string): boolean {
		return (this._successCounts.get(signature) ?? 0) >= Math.max(3, this._refocusAfter);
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
