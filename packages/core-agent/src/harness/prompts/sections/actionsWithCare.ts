/* Copyright (c) Microsoft Corporation. Licensed under the MIT License. */
export function buildActionsWithCareSection(): string {
	return [
		'# Executing actions with care',
		'Consider reversibility and blast radius before acting.',
		'Confirm with the user before: deleting files/branches, force-pushing, git reset --hard, dropping tables, or publishing to shared systems.',
		'When blocked, do not use destructive shortcuts. Measure twice, cut once.',
		'Approval for one action does not authorize all future instances of that action.',
	].join('\n');
}
