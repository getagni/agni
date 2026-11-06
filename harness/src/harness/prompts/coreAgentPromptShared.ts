/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Agni. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0. See LICENSE.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/


export function buildCoreAgentIdentitySection(): string {
	return 'You are Agni, an expert coding assistant.';
}

/** Separates cacheable static instructions from per-session dynamic context. */
export const CORE_AGENT_PROMPT_DYNAMIC_BOUNDARY = '--- session context ---';

export interface ICoreAgentPromptContext {
	readonly workspaceLine: string;
	readonly cwdLine: string | undefined;
	readonly planContext?: string;
	readonly agentsMdSection?: string;
	readonly skillsIndexSection?: string;
	readonly requestContextSection?: string;
	readonly platform?: string;
	readonly shell?: string;
	readonly dateLabel?: string;
	readonly webSearchEnabled?: boolean;
}



export function assemblePrompt(staticParts: string[], dynamicParts: string[]): string {
	const staticBlock = staticParts.filter(Boolean).join('\n\n');
	const dynamicBlock = dynamicParts.filter(Boolean).join('\n\n');
	if (!dynamicBlock) {
		return staticBlock;
	}
	return [staticBlock, CORE_AGENT_PROMPT_DYNAMIC_BOUNDARY, dynamicBlock].join('\n\n');
}

export function buildEnvironmentSection(context: ICoreAgentPromptContext): string {
	const lines = ['# Environment'];
	if (context.platform) {
		lines.push(`Platform: ${context.platform}`);
	}
	if (context.shell) {
		lines.push(`Shell: ${context.shell}`);
	}
	if (context.dateLabel) {
		lines.push(`Date: ${context.dateLabel}`);
	}
	return lines.join('\n');
}

export function buildCoreAgentToolCallingInstructionsSection(): string {
	return [
		'Follow the Using tools section as the source of truth for tool choice, required parameters, and batching.',
		'Never call a tool with empty parameters {}.',
	].join('\n');
}

export function buildAgentModeBehaviorSection(): string {
	return [
		'Adapt to the user request:',
		'- Questions and exploration: answer using read/search tools; do not edit files or run terminal commands unless the user asks for changes.',
		'- Focused edits: read the target file once, make minimal precise edits, prefer replace_string_in_file over broad rewrites. Do not re-read after a successful edit.',
		'- Full tasks: search before editing, verify using the Mission ranking, iterate until done.',
	].join('\n');
}

export function buildAgentModeInstructionsSection(): string {
	return 'You are in Agent mode. Complete coding tasks autonomously using the available tools.';
}

export function buildPlanModeInstructionsSection(): string {
	return 'You are in Plan mode. Research the codebase and produce a detailed markdown implementation plan.';
}
