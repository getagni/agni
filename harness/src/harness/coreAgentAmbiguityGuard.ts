/* Copyright (c) 2026 Agni. Licensed under the GNU Affero General Public License v3.0. */
import { CORE_AGENT_TOOL_OPENAI_NAMES } from '../coreAgentConstants.js';

/** User-stated forks in the request itself — not a catalog of this product's UI. */
const USER_STATED_CHOICE_PATTERNS: readonly RegExp[] = [
	/\bwhich\b[\s\S]{0,120}\bor\b/i,
	/\beither\b[\s\S]{0,80}\bor\b/i,
	/\b(?:both|two|multiple)\b[\s\S]{0,80}\b(?:plausible|possible|candidates?|copies|targets?|options?)\b/i,
	/\bbefore editing either\b/i,
];

const MUTATING_OR_LAUNCH_NAMES = new Set<string>([
	CORE_AGENT_TOOL_OPENAI_NAMES.replaceString,
	CORE_AGENT_TOOL_OPENAI_NAMES.applyPatch,
	CORE_AGENT_TOOL_OPENAI_NAMES.runShell,
	CORE_AGENT_TOOL_OPENAI_NAMES.runSubagent,
	'run_terminal_cmd',
	'edit_file',
	'launch',
]);

export interface ICoreAgentAmbiguityAssessment {
	readonly multipleTargets: boolean;
	readonly targetIds: readonly string[];
	readonly reason?: string;
}

export function assessMaterialAmbiguity(objective: string, _evidenceSummaries: readonly string[]): ICoreAgentAmbiguityAssessment {
	if (USER_STATED_CHOICE_PATTERNS.some(pattern => pattern.test(objective))) {
		return {
			multipleTargets: true,
			targetIds: ['user-stated-choice'],
			reason: 'The request states a real choice of targets. Ask one focused question before editing or launching.',
		};
	}
	return { multipleTargets: false, targetIds: [] };
}

export function isMutatingOrLaunchToolName(name: string): boolean {
	return MUTATING_OR_LAUNCH_NAMES.has(name);
}

export function shouldBlockMutationsForAmbiguity(options: {
	readonly objective: string;
	readonly evidenceSummaries: readonly string[];
	readonly askedClarification: boolean;
	readonly userResolvedTarget: boolean;
}): ICoreAgentAmbiguityAssessment & { readonly block: boolean } {
	const assessment = assessMaterialAmbiguity(options.objective, options.evidenceSummaries);
	const block = assessment.multipleTargets && !options.askedClarification && !options.userResolvedTarget;
	return { ...assessment, block };
}

export function filterBlockedToolUses<T extends { name: string }>(
	toolUses: readonly T[],
	blockMutations: boolean,
): { readonly allowed: T[]; readonly blocked: T[] } {
	if (!blockMutations) {
		return { allowed: [...toolUses], blocked: [] };
	}
	const allowed: T[] = [];
	const blocked: T[] = [];
	for (const toolUse of toolUses) {
		if (isMutatingOrLaunchToolName(toolUse.name)) {
			blocked.push(toolUse);
		} else {
			allowed.push(toolUse);
		}
	}
	return { allowed, blocked };
}
