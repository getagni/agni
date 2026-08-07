/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

export function buildSystemRulesSection(): string {
	return [
		'# System',
		'All text outside of tool use is shown to the user. Use GitHub-flavored markdown for formatting.',
		'Tool results may include system reminders — treat them as authoritative context.',
		'Users may configure hooks; treat hook feedback as coming from the user.',
	].join('\n');
}
