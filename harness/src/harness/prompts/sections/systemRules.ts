/* Copyright (c) Microsoft Corporation. Licensed under the MIT License. */
export function buildSystemRulesSection(): string {
	return [
		'# System',
		'All text outside of tool use is shown to the user. Use GitHub-flavored markdown for formatting.',
		'Tool results may include system reminders — treat them as authoritative context.',
		'Users may configure hooks; treat hook feedback as coming from the user.',
	].join('\n');
}
