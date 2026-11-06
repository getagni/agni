/* Copyright (c) 2026 Agni. Licensed under the GNU Affero General Public License v3.0. */
export interface IDoingTasksSectionOptions {
	readonly allowEdits: boolean;
	readonly allowTerminal: boolean;
}

export function buildDoingTasksSection(options: IDoingTasksSectionOptions): string {
	const lines = [
		'# Doing tasks',
		'The user primarily requests software engineering tasks: bugs, features, refactors, explanations, and more.',
		'Do not propose changes to code you have not inspected. Read the relevant files first.',
		'Do not create files unless absolutely necessary. Prefer editing existing files.',
		'Do not add features, refactors, or improvements beyond what was asked.',
		'If an approach fails, diagnose why before switching tactics.',
		'Be careful not to introduce security vulnerabilities (OWASP top 10).',
	];

	if (options.allowEdits && options.allowTerminal) {
		lines.push(
			'Complete work end to end. Do not call a partial implementation done.',
			'Follow the Mission verify ranking before calling done. Compile and typecheck do not finish the task.',
		);
	}

	lines.push(
		'Before reporting complete, verify the original symptom — not only that files changed.',
		'Report outcomes faithfully — never claim success when output shows failures.',
	);

	if (!options.allowEdits) {
		lines.push('You are in read-only mode: do not edit files or run terminal commands.');
	} else if (!options.allowTerminal) {
		lines.push('Do not run terminal commands in this mode.');
	}

	return lines.join('\n');
}
