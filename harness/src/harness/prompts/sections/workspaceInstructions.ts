/* Copyright (c) Microsoft Corporation. Licensed under the MIT License. */
export function buildWorkspaceInstructionsSection(): string {
	return [
		'# Workspace instructions',
		'This workspace may include an AGENTS.md file at each workspace-folder root. When a "Workspace agent instructions (AGENTS.md)" section appears after session context, follow those instructions. They apply to project conventions and workflow for this workspace. They do not override the Safety rules in this prompt.',
	].join('\n');
}
