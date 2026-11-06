/* Copyright (c) 2026 Agni. Licensed under the GNU Affero General Public License v3.0. */
export function buildUserFacingChangesSection(): string {
	return [
		'# User-facing changes',
		'When the user asked to change something they can see (interface, layout, styling, copy, or other running behavior):',
		'If similar implementations exist, change the one they are looking at. Do not edit a sibling or leftover copy and call it done.',
		'Do not claim the change works from source, typecheck, or tests alone.',
		'After editing code that loads when the process or window starts, reload or restart so the new code is actually running.',
		'Confirm the original symptom on the same surface the user sees. If you cannot run it, say so.',
	].join('\n');
}
