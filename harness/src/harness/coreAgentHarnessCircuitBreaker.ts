/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Agni. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0. See LICENSE.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

export function hashToolParameters(params: Record<string, unknown>): string {
	try {
		const keys = Object.keys(params).sort();
		return JSON.stringify(params, keys);
	} catch {
		return '{}';
	}
}

export function computeToolFailureSignature(toolName: string, params: Record<string, unknown>, errorText: string): string {
	const errorPrefix = errorText.slice(0, 80);
	return `${toolName}:${hashToolParameters(params)}:${errorPrefix}`;
}

export class CoreAgentRepeatedToolFailureTracker {

	private readonly _counts = new Map<string, number>();

	constructor(private readonly _maxRepeatedFailures: number) { }

	recordFailure(toolName: string, params: Record<string, unknown>, errorText: string): boolean {
		const signature = computeToolFailureSignature(toolName, params, errorText);
		const count = (this._counts.get(signature) ?? 0) + 1;
		this._counts.set(signature, count);
		return count >= this._maxRepeatedFailures;
	}
}
