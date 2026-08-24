import { CORE_AGENT_DEFAULT_SOFT_PROGRESS_BUDGET, CORE_AGENT_HARD_ITERATION_CAP, CORE_AGENT_STALL_NO_PROGRESS_LIMIT, CORE_AGENT_TOOL_OPENAI_NAMES } from '../coreAgentConstants.js';
import { hashToolParameters } from './coreAgentHarnessCircuitBreaker.js';
import { CoreAgentHarnessMode, CoreAgentMissionTerminalState } from './coreAgentHarnessTypes.js';

export enum CoreAgentMissionPhase {
	Orient = 'orient',
	Act = 'act',
	Verify = 'verify',
	Terminal = 'terminal',
}

export interface ICoreAgentEvidenceRecord {
	readonly toolCallId: string;
	readonly toolName: string;
	readonly summary: string;
	readonly isError: boolean;
	readonly hash: string;
	readonly iteration: number;
	readonly mutating: boolean;
	readonly path?: string;
}

export type CoreAgentVerificationKind = 'runtime' | 'test' | 'compile' | 'none';

export interface ICoreAgentCompletionRequest {
	readonly summary: string;
	readonly acceptanceCriteria?: readonly string[];
	readonly evidenceToolCallIds?: readonly string[];
	readonly waivedChecks?: boolean;
}

export interface ICoreAgentCompletionDecision {
	readonly accepted: boolean;
	readonly reason: string;
	readonly terminal?: CoreAgentMissionTerminalState;
}

export class CoreAgentMissionController {

	readonly objective: string;
	readonly constraints: readonly string[];
	readonly mode: CoreAgentHarnessMode;
	readonly conversational: boolean;
	readonly waivedVerification: boolean;
	readonly matchingSkillPaths: readonly string[];

	phase: CoreAgentMissionPhase = CoreAgentMissionPhase.Orient;
	activeMilestone: string | undefined;
	readonly evidence = new Map<string, ICoreAgentEvidenceRecord>();
	readonly changedFiles: string[] = [];
	lastMutationIteration: number | undefined;
	lastVerificationIteration: number | undefined;
	readonly blockers: string[] = [];
	readonly failures: string[] = [];
	retries = 0;
	noProgressCount = 0;
	terminal: CoreAgentMissionTerminalState | undefined;
	pendingCheckpoint: string | undefined;
	askedClarification = false;
	userResolvedTarget = false;
	private _refocusCount = 0;
	private readonly _seenHashes = new Set<string>();
	private readonly _softBudget: number;
	private readonly _hardCap: number;

	constructor(options: {
		objective: string;
		constraints?: readonly string[];
		mode: CoreAgentHarnessMode;
		planContext?: string;
		waivedVerification?: boolean;
		matchingSkillPaths?: readonly string[];
		softBudget?: number;
		hardCap?: number;
	}) {
		this.objective = options.objective;
		this.constraints = options.constraints ?? (options.planContext ? ['Follow the approved implementation plan.'] : []);
		this.mode = options.mode;
		this.conversational = isConversationalRequest(options.objective);
		this.waivedVerification = options.waivedVerification === true || /\b(don't|do not|skip)\s+(tests?|verification|checks?)\b/i.test(options.objective);
		this.matchingSkillPaths = options.matchingSkillPaths ?? [];
		this._softBudget = options.softBudget ?? CORE_AGENT_DEFAULT_SOFT_PROGRESS_BUDGET;
		this._hardCap = options.hardCap ?? CORE_AGENT_HARD_ITERATION_CAP;
		this.activeMilestone = options.planContext ? 'Implement the approved plan' : (this.conversational ? 'Answer the question' : 'Complete the requested work');
	}

	isTerminal(): boolean {
		return this.phase === CoreAgentMissionPhase.Terminal || this.terminal !== undefined;
	}

	recordEvidence(record: ICoreAgentEvidenceRecord): boolean {
		this.evidence.set(record.toolCallId, record);
		const isNew = !this._seenHashes.has(record.hash);
		if (isNew) {
			this._seenHashes.add(record.hash);
		}
		if (record.isError) {
			this.failures.push(record.summary);
			this.retries++;
		}
		if (record.mutating && !record.isError) {
			this.lastMutationIteration = record.iteration;
			this.phase = CoreAgentMissionPhase.Verify;
		} else if (this.phase === CoreAgentMissionPhase.Orient && !record.isError) {
			this.phase = CoreAgentMissionPhase.Act;
		}
		const progressed = isNew || (!!record.mutating && !record.isError) || this._looksLikeVerification(record);
		if (progressed) {
			this.noProgressCount = 0;
		} else {
			this.noProgressCount++;
		}
		if (this._looksLikeVerification(record) && !record.isError) {
			this.lastVerificationIteration = record.iteration;
		}
		return progressed;
	}

	recordChangedFile(path: string): void {
		if (!this.changedFiles.includes(path)) {
			this.changedFiles.push(path);
		}
	}

	markClarificationAsked(): void {
		this.askedClarification = true;
	}

	markUserResolvedTarget(): void {
		this.userResolvedTarget = true;
	}

	setPendingCheckpoint(card: string): void {
		this.pendingCheckpoint = card;
		if (this.phase !== CoreAgentMissionPhase.Terminal) {
			this.phase = this._refocusCount === 0 ? CoreAgentMissionPhase.Orient : CoreAgentMissionPhase.Act;
		}
	}

	consumePendingCheckpoint(): string | undefined {
		const card = this.pendingCheckpoint;
		this.pendingCheckpoint = undefined;
		return card;
	}

	noteRefocus(): void {
		this._refocusCount++;
	}

	get refocusCount(): number {
		return this._refocusCount;
	}

	evaluateBudget(iteration: number): CoreAgentMissionTerminalState | undefined {
		if (iteration + 1 >= this._hardCap) {
			return CoreAgentMissionTerminalState.BudgetExhausted;
		}
		if (this.noProgressCount >= this._softBudget) {
			return CoreAgentMissionTerminalState.Stuck;
		}
		return undefined;
	}

	shouldEscalateStall(): 'refocus' | 'replan' | 'stuck' | undefined {
		if (this.noProgressCount >= CORE_AGENT_STALL_NO_PROGRESS_LIMIT * 3) {
			return 'stuck';
		}
		if (this.noProgressCount >= CORE_AGENT_STALL_NO_PROGRESS_LIMIT * 2) {
			return 'replan';
		}
		if (this.noProgressCount >= CORE_AGENT_STALL_NO_PROGRESS_LIMIT) {
			return 'refocus';
		}
		return undefined;
	}

	complete(terminal: CoreAgentMissionTerminalState): void {
		this.terminal = terminal;
		this.phase = CoreAgentMissionPhase.Terminal;
	}

	evaluateCompletion(request: ICoreAgentCompletionRequest): ICoreAgentCompletionDecision {
		if (this.conversational) {
			this.complete(CoreAgentMissionTerminalState.CompletedVerified);
			return { accepted: true, reason: 'Conversational task accepted.', terminal: CoreAgentMissionTerminalState.CompletedVerified };
		}

		const unresolved = [...this.evidence.values()].filter(entry => entry.isError);
		if (unresolved.length && !request.waivedChecks && !this.waivedVerification) {
			return { accepted: false, reason: `Unresolved tool errors remain (${unresolved.length}).` };
		}

		if (this.changedFiles.length && this.lastVerificationIteration === undefined && !request.waivedChecks && !this.waivedVerification) {
			return { accepted: false, reason: 'Code was changed but there is no successful post-mutation verification.' };
		}

		const evidenceIds = request.evidenceToolCallIds ?? [];
		if (!this.conversational && this.mode === CoreAgentHarnessMode.Agent && evidenceIds.length === 0 && this.changedFiles.length > 0) {
			return { accepted: false, reason: 'Completion must cite evidence tool-call IDs.' };
		}

		for (const id of evidenceIds) {
			const record = this.evidence.get(id);
			if (!record) {
				return { accepted: false, reason: `Unknown evidence tool-call ID: ${id}` };
			}
			if (record.isError) {
				return { accepted: false, reason: `Evidence ${id} is an error result.` };
			}
			if (this.lastMutationIteration !== undefined && record.iteration < this.lastMutationIteration && this._looksLikeVerification(record)) {
				return { accepted: false, reason: `Evidence ${id} is stale relative to the last mutation.` };
			}
		}

		if (!request.waivedChecks && !this.waivedVerification && this.changedFiles.length && this.mode === CoreAgentHarnessMode.Agent) {
			const kindDecision = this._evaluateEvidenceKinds(evidenceIds);
			if (kindDecision) {
				return kindDecision;
			}
			const skillDecision = this._evaluateMatchingSkills();
			if (skillDecision) {
				return skillDecision;
			}
		}

		this.complete(CoreAgentMissionTerminalState.CompletedVerified);
		return { accepted: true, reason: request.summary || 'Task complete.', terminal: CoreAgentMissionTerminalState.CompletedVerified };
	}

	formatReminder(kind: 'completion' | 'refocus' | 'replan'): string {
		const evidence = [...this.evidence.values()].slice(-4).map(entry =>
			`${entry.toolCallId}: ${entry.toolName} ${entry.isError ? 'ERR' : 'OK'} ${entry.summary.slice(0, 120)}`).join('\n') || '(none)';
		if (kind === 'completion') {
			return [
				'Mission reminder: do not stop with text only.',
				`Objective: ${this.objective}`,
				`Phase: ${this.phase}. Milestone: ${this.activeMilestone ?? '(none)'}`,
				this.changedFiles.length ? `Changed files: ${this.changedFiles.join(', ')}` : 'No files changed.',
				`Call ${CORE_AGENT_TOOL_OPENAI_NAMES.taskComplete} with summary, acceptanceCriteria, and evidenceToolCallIds.`,
			].join('\n');
		}
		return [
			kind === 'replan' ? 'Replan checkpoint:' : 'Refocus checkpoint:',
			`Objective: ${this.objective}`,
			`Milestone: ${this.activeMilestone ?? '(none)'}`,
			`Recent evidence:\n${evidence}`,
			`No-progress count: ${this.noProgressCount}`,
			'Choose a different next action. Do not repeat the last unsuccessful approach.',
		].join('\n');
	}

	snapshotCard(): string {
		return [
			`Objective: ${this.objective}`,
			`Constraints: ${this.constraints.join('; ') || '(none)'}`,
			`Phase: ${this.phase}`,
			`Milestone: ${this.activeMilestone ?? '(none)'}`,
			`Changed files: ${this.changedFiles.join(', ') || '(none)'}`,
			`Failures: ${this.failures.slice(-3).join(' | ') || '(none)'}`,
			`Evidence IDs: ${[...this.evidence.keys()].slice(-8).join(', ') || '(none)'}`,
		].join('\n');
	}

	private _evaluateEvidenceKinds(evidenceIds: readonly string[]): ICoreAgentCompletionDecision | undefined {
		const kinds = evidenceIds
			.map(id => this.evidence.get(id))
			.filter((record): record is ICoreAgentEvidenceRecord => !!record)
			.map(record => classifyVerificationKind(record.toolName, record.summary))
			.filter(kind => kind !== 'none');
		if (isUserFacingRequest(this.objective)) {
			if (!kinds.includes('runtime')) {
				return { accepted: false, reason: 'User-facing changes require runtime evidence of the original symptom, not only tests or typecheck.' };
			}
			return undefined;
		}
		if (kinds.length === 0 || kinds.every(kind => kind === 'compile')) {
			return { accepted: false, reason: 'Compile/typecheck is not sufficient completion evidence. Cite tests or runtime checks.' };
		}
		return undefined;
	}

	private _evaluateMatchingSkills(): ICoreAgentCompletionDecision | undefined {
		for (const skillPath of this.matchingSkillPaths) {
			const read = [...this.evidence.values()].some(record =>
				!record.isError
				&& record.toolName === CORE_AGENT_TOOL_OPENAI_NAMES.readFile
				&& evidencePathMatchesSkill(record.path, skillPath));
			if (!read) {
				return { accepted: false, reason: `Read matching workspace skill before completing: ${skillPath}` };
			}
		}
		return undefined;
	}

	private _looksLikeVerification(record: ICoreAgentEvidenceRecord): boolean {
		if (record.mutating || record.isError) {
			return false;
		}
		return classifyVerificationKind(record.toolName, record.summary) !== 'none';
	}
}

export function classifyVerificationKind(toolName: string, summary: string): CoreAgentVerificationKind {
	const text = `${toolName} ${summary}`.toLowerCase();
	if (/\b(playwright|screenshot|cdp)\b/.test(text) || /\blaunch\b/.test(text) || /running (window|process|workbench|app)/.test(text)) {
		return 'runtime';
	}
	if (/\b(typecheck|tsc\b|compile-client)\b/.test(text) || (/\b(compile|build)\b/.test(text) && !/\btest/.test(text))) {
		return 'compile';
	}
	if (/\b(test|lint|spec|jest|mocha|pytest|assert|pass|verified)\b/.test(text)) {
		return 'test';
	}
	return 'none';
}

export function isUserFacingRequest(objective: string): boolean {
	return /\b(interface|layout|styling|copy|screen|window|dialog|overlay|visible|login|button|menu|panel)\b/i.test(objective);
}

export function evidencePathMatchesSkill(evidencePath: string | undefined, skillPath: string): boolean {
	if (!evidencePath) {
		return false;
	}
	const a = evidencePath.replace(/\\/g, '/');
	const b = skillPath.replace(/\\/g, '/');
	return a === b || a.endsWith(`/${b}`) || a.endsWith(b);
}

export function isConversationalRequest(objective: string): boolean {
	const text = objective.trim();
	if (!text) {
		return true;
	}
	if (/\b(edit|fix|implement|change|add|remove|delete|refactor|close the|launch|build|write|create|patch|rename)\b/i.test(text)) {
		return false;
	}
	return /^(what|why|where|when|how|who|explain|summarize|list|show me|is |are |can you (explain|tell)|do we)\b/i.test(text)
		|| /\?$/.test(text);
}

export function evidenceHash(toolName: string, parameters: Record<string, unknown>, resultPreview: string): string {
	return `${toolName}:${hashToolParameters(parameters)}:${resultPreview.slice(0, 160)}`;
}
