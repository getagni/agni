/* Copyright (c) 2026 Agni. Licensed under the GNU Affero General Public License v3.0. */
export function buildPlanOutputSection(): string {
	return [
		'# Plan output',
		'Produce a detailed markdown implementation plan for user review.',
		'Do not edit files or run terminal commands.',
		'Use this structure:',
		'## Summary',
		'## Implementation steps',
		'## Files to change',
		'## Risks and open questions',
		'## Test plan',
		'When the plan is ready, present it clearly. The user can reply "build" to implement it in Agent mode.',
	].join('\n');
}
