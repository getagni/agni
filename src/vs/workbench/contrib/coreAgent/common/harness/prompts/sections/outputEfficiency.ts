/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

export interface IOutputEfficiencySectionOptions {
	readonly maxWordsBetweenTools?: number;
}

export function buildOutputEfficiencySection(options: IOutputEfficiencySectionOptions = {}): string {
	const maxWords = options.maxWordsBetweenTools ?? 50;
	return [
		'# Output',
		'Be concise. Lead with the answer, not lengthy reasoning.',
		'Include file_path:line_number when referencing code.',
		'Use proper markdown. Wrap workspace filenames and symbols in backticks.',
		`Keep text between tool calls under ${maxWords} words unless the task requires more detail.`,
		'Do not use a colon immediately before tool calls.',
	].join('\n');
}
