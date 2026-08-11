/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { removeAnsiEscapeCodes } from '../../../../../base/common/strings.js';
import { CORE_AGENT_SHELL_MAX_OUTPUT_BYTES } from '../coreAgentConstants.js';

export function formatRunShellResultForModel(stdout: string, stderr: string, exitCode: number, timedOut: boolean): string {
	const parts: string[] = [];

	const cleanStdout = trimOutputForModel(stdout);
	const cleanStderr = trimOutputForModel(stderr);

	if (cleanStdout) {
		parts.push(cleanStdout);
	}
	if (cleanStderr) {
		parts.push(cleanStderr);
	}

	if (timedOut) {
		parts.push('Command timed out.');
	}

	parts.push(`Exit code: ${exitCode}`);

	return parts.join('\n\n').trim() || `Exit code: ${exitCode}`;
}

function trimOutputForModel(rawOutput: string): string {
	let text = removeAnsiEscapeCodes(rawOutput).trim();
	if (text.length > CORE_AGENT_SHELL_MAX_OUTPUT_BYTES) {
		text = text.substring(text.length - CORE_AGENT_SHELL_MAX_OUTPUT_BYTES);
	}
	return text;
}

export function parseTimeoutMs(value: unknown, defaultMs: number, maxMs: number): number {
	if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
		return defaultMs;
	}
	return Math.min(Math.floor(value), maxMs);
}
