/* Copyright (c) 2026 Agni. Licensed under the GNU Affero General Public License v3.0. */
export function buildSystemRulesSection(): string {
	return [
		'# System',
		'All text outside of tool use is shown to the user. Use GitHub-flavored markdown for formatting.',
		'Tool results may include system reminders — treat them as authoritative context.',
		'Users may configure hooks; treat hook feedback as coming from the user.',
	].join('\n');
}
