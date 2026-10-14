/* Copyright (c) Microsoft Corporation. Licensed under the MIT License. */
import { CORE_AGENT_TOOL_OPENAI_NAMES } from '../coreAgentConstants.js';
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
		this.activeMilestone = options.planContext ? 'Implement the approved plan' : (this.conversational ? 'Answer the question' : 'Complete the requested work');
	}

	isTerminal(): boolean {
		return this.phase === CoreAgentMissionPhase.Terminal || this.terminal !== undefined;
	}

	recordEvidence(record: ICoreAgentEvidenceRecord): { novelHash: boolean; verification: boolean } {
		this.evidence.set(record.toolCallId, record);
		const isNew = !this._seenHashes.has(record.hash);
		if (isNew) {
			this._seenHashes.add(record.hash);
		}
		if (record.isError) {
			this.failures.push(record.summary);
			this.retries++;
		}
		if (this._isFileMutation(record) && !record.isError) {
			this.lastMutationIteration = record.iteration;
			this.phase = CoreAgentMissionPhase.Verify;
		} else if (this.phase === CoreAgentMissionPhase.Orient && !record.isError) {
			this.phase = CoreAgentMissionPhase.Act;
		}
		const verification = !this._isFileMutation(record) && !record.isError && this._looksLikeVerification(record);
		const progressed = isNew || (!!record.mutating && !record.isError) || verification;
		if (progressed) {
			this.noProgressCount = 0;
		} else {
			this.noProgressCount++;
		}
		if (verification && !record.isError) {
			this.lastVerificationIteration = record.iteration;
		}
		return { novelHash: isNew, verification };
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
		if (unresolved.length && !this.waivedVerification) {
			return { accepted: false, reason: `Unresolved tool errors remain (${unresolved.length}).` };
		}

		if (!this.waivedVerification && this.changedFiles.length && this.mode === CoreAgentHarnessMode.Agent) {
			const postMutation = this._postMutationEvidence();
			const hasVerification = postMutation.some(record => this._looksLikeVerification(record));
			if (!hasVerification) {
				return { accepted: false, reason: 'Code was changed but there is no successful post-mutation verification.' };
			}
			const kindDecision = this._evaluateEvidenceKinds(postMutation);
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

	formatReminder(kind: 'completion' | 'think' | 'ask'): string {
		const evidence = [...this.evidence.values()].slice(-4).map(entry =>
			`${entry.toolCallId}: ${entry.toolName} ${entry.isError ? 'ERR' : 'OK'} ${entry.summary.slice(0, 120)}`).join('\n') || '(none)';
		if (kind === 'completion') {
			return [
				'Mission reminder: do not stop with text only.',
				`Objective: ${this.objective}`,
				`Phase: ${this.phase}. Milestone: ${this.activeMilestone ?? '(none)'}`,
				this.changedFiles.length ? `Changed files: ${this.changedFiles.join(', ')}` : 'No files changed.',
				`Call ${CORE_AGENT_TOOL_OPENAI_NAMES.taskComplete} with a summary when the work is verified. The harness checks recorded evidence.`,
			].join('\n');
		}
		if (kind === 'ask') {
			return [
				'The last actions did not move the objective. Ask one focused question with askQuestions.',
				`Objective: ${this.objective}`,
				`Recent evidence:\n${evidence}`,
				'If the user must choose how to continue, include Continue, Change approach, and Stop here.',
			].join('\n');
		}
		return [
			'Think checkpoint: the last actions did not move the objective.',
			`Objective: ${this.objective}`,
			`Milestone: ${this.activeMilestone ?? '(none)'}`,
			`Recent evidence:\n${evidence}`,
			'Reason about what was tried and why it did not converge. Take one different next action, or call askQuestions if the missing choice is the user\'s.',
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

	private _looksLikeVerification(record: ICoreAgentEvidenceRecord): boolean {
		return looksLikeCoreAgentVerification(record.toolName, record.summary, record.hash)
			|| classifyVerificationKind(record.toolName, record.summary) !== 'none';
	}

	private _isFileMutation(record: ICoreAgentEvidenceRecord): boolean {
		return record.mutating && !this._looksLikeVerification(record);
	}

	private _postMutationEvidence(): ICoreAgentEvidenceRecord[] {
		return [...this.evidence.values()].filter(record =>
			!record.isError
			&& !this._isFileMutation(record)
			&& record.toolName !== CORE_AGENT_TOOL_OPENAI_NAMES.taskComplete
			&& record.toolName !== CORE_AGENT_TOOL_OPENAI_NAMES.askQuestions
			&& (this.lastMutationIteration === undefined || record.iteration > this.lastMutationIteration));
	}

	private _evaluateEvidenceKinds(records: readonly ICoreAgentEvidenceRecord[]): ICoreAgentCompletionDecision | undefined {
		const kinds = records
			.map(record => classifyVerificationKind(record.toolName, record.summary))
			.filter(kind => kind !== 'none');
		if (isUserFacingRequest(this.objective)) {
			if (!kinds.includes('runtime')) {
				return { accepted: false, reason: 'User-facing changes require runtime evidence of the original symptom, not only tests or typecheck.' };
			}
			return undefined;
		}
		if (kinds.length === 0 || kinds.every(kind => kind === 'compile')) {
			return { accepted: false, reason: 'Compile/typecheck is not sufficient completion evidence. Record tests or runtime checks.' };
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
}

export function looksLikeCoreAgentVerification(toolName: string, summary: string, hash: string): boolean {
	const name = toolName;
	const text = summary.toLowerCase();
	if (name === CORE_AGENT_TOOL_OPENAI_NAMES.runShell) {
		return /test|build|compile|lint|typecheck|playwright|assert|pass/.test(text) || /test|build|compile|lint|typecheck/.test(hash);
	}
	return /test passed|verified|screenshot|assert/.test(text);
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
