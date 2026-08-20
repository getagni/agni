export interface IDoingTasksSectionOptions {
	readonly allowEdits: boolean;
	readonly allowTerminal: boolean;
}

export function buildDoingTasksSection(options: IDoingTasksSectionOptions): string {
	const lines = [
		'# Doing tasks',
		'The user primarily requests software engineering tasks: bugs, features, refactors, explanations, and more.',
		'Do not propose changes to code you have not inspected. Read the relevant files first. Use index only when a large source file needs a compact skeleton.',
		'Do not create files unless absolutely necessary. Prefer editing existing files.',
		'Do not add features, refactors, or improvements beyond what was asked.',
		'If an approach fails, diagnose why before switching tactics.',
		'Be careful not to introduce security vulnerabilities (OWASP top 10).',
	];

	if (options.allowEdits && options.allowTerminal) {
		lines.push(
			'Complete work end to end. Do not call a partial implementation done.',
			'If you changed code, compile and run the relevant tests before saying done. If the project has no compile step or test command, say so instead of claiming done. Skip this only when the user explicitly asks not to run those checks.',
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
