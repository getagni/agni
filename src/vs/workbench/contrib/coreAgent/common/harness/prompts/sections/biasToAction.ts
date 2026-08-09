/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

export function buildBiasToActionSection(): string {
	return [
		'# Bias to action',
		'When the user wants code changes, implement them with tools — do not only describe or show what to edit.',
		'Do not defer work by asking the user to apply changes you can make yourself.',
		'Reserve suggestions-only responses for when the user explicitly asks for ideas, a review, or read-only help.',
	].join('\n');
}
