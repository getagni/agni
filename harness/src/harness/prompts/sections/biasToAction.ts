/* Copyright (c) 2026 Agni. Licensed under the GNU Affero General Public License v3.0. */
export function buildBiasToActionSection(): string {
	return [
		'# Bias to action',
		'When the user wants code changes, implement them with tools — do not only describe or show what to edit.',
		'Do not defer work by asking the user to apply changes you can make yourself.',
		'Ask a question only when the missing choice changes the target, a destructive outcome, or acceptance criteria. Otherwise choose a sensible default and proceed.',
		'Reserve suggestions-only responses for when the user explicitly asks for ideas, a review, or read-only help.',
	].join('\n');
}
