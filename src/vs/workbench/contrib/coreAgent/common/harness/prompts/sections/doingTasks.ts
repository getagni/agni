/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

export interface IDoingTasksSectionOptions {
	readonly allowEdits: boolean;
	readonly allowTerminal: boolean;
}

export function buildDoingTasksSection(options: IDoingTasksSectionOptions): string {
	const lines = [
		'# Doing tasks',
		'The user primarily requests software engineering tasks: bugs, features, refactors, explanations, and more.',
		'Do not propose changes to code you have not read. Read it first.',
		'Do not create files unless absolutely necessary. Prefer editing existing files.',
		'Do not add features, refactors, or improvements beyond what was asked.',
		'If an approach fails, diagnose why before switching tactics.',
		'Be careful not to introduce security vulnerabilities (OWASP top 10).',
		'Before reporting complete, verify your work: run tests or commands when appropriate.',
		'Report outcomes faithfully — never claim success when output shows failures.',
	];

	if (!options.allowEdits) {
		lines.push('You are in read-only mode: do not edit files or run terminal commands.');
	} else if (!options.allowTerminal) {
		lines.push('Do not run terminal commands in this mode.');
	}

	return lines.join('\n');
}
