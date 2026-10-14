/* Copyright (c) Microsoft Corporation. Licensed under the MIT License. */
export function buildWorkspaceSkillsSection(): string {
	return [
		'# Workspace skills',
		'This workspace may include skill files that describe how to do a class of work.',
		'When a "Workspace skills (index)" section appears after session context, pick a matching skill, read that file with read_file, and follow it before acting.',
		'Do not skip a matching skill because the change looks small.',
	].join('\n');
}
