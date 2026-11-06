/* Copyright (c) 2026 Agni. Licensed under the GNU Affero General Public License v3.0. */
export interface IOutputEfficiencySectionOptions {
	readonly maxWordsBetweenTools?: number;
}

export const CORE_AGENT_VISIBLE_TOOL_TURN_WORD_CAP = 80;

export function visiblePrefixByWordLimit(text: string, maxWords: number = CORE_AGENT_VISIBLE_TOOL_TURN_WORD_CAP): string {
	if (maxWords <= 0 || !text) {
		return '';
	}
	const matches = [...text.matchAll(/\S+/g)];
	if (matches.length <= maxWords) {
		return text;
	}
	const last = matches[maxWords - 1]!;
	return text.slice(0, last.index + last[0].length);
}

export function buildOutputEfficiencySection(options: IOutputEfficiencySectionOptions = {}): string {
	const maxWords = options.maxWordsBetweenTools ?? 50;
	return [
		'# Output',
		'Be concise. Lead with the answer, not lengthy reasoning.',
		`On tool turns, write a short user-visible status (what you are doing next). Keep it under ${maxWords} words.`,
		'Do not dump chain-of-thought as markdown; native thinking is shown in a separate thinking block.',
		'Include file_path:line_number when referencing code.',
		'Use proper markdown. Wrap workspace filenames and symbols in backticks.',
		'Do not use a colon immediately before tool calls.',
	].join('\n');
}
