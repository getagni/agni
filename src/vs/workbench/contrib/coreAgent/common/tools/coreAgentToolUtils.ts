/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { URI } from '../../../../../base/common/uri.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { IToolResult } from '../../../chat/common/tools/languageModelToolsService.js';
import { createToolSimpleTextResult } from '../../../chat/common/tools/builtinTools/toolHelpers.js';

export function normalizeToolParameters(parameters: unknown): Record<string, unknown> {
	let params: Record<string, unknown>;
	if (typeof parameters === 'string') {
		try {
			const parsed: unknown = JSON.parse(parameters);
			if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
				params = parsed as Record<string, unknown>;
			} else {
				return {};
			}
		} catch {
			return {};
		}
	} else if (parameters && typeof parameters === 'object' && !Array.isArray(parameters)) {
		params = parameters as Record<string, unknown>;
	} else {
		return {};
	}

	return flattenToolParameters(params);
}

/** Unwrap common nested shapes (`input`, `parameters`) from provider tool-call payloads. */
export function flattenToolParameters(params: Record<string, unknown>): Record<string, unknown> {
	for (const key of ['input', 'parameters', 'args'] as const) {
		const nested = params[key];
		if (nested && typeof nested === 'object' && !Array.isArray(nested)) {
			return { ...params, ...(nested as Record<string, unknown>) };
		}
	}
	return params;
}

export function getStringParam(params: Record<string, unknown>, keys: readonly string[]): string | undefined {
	for (const key of keys) {
		const value = params[key];
		if (typeof value === 'string' && value.trim().length > 0) {
			return value.trim();
		}
	}
	return undefined;
}

/** Like getStringParam but allows empty strings when the key is present. */
export function getRawStringParam(params: Record<string, unknown>, keys: readonly string[]): string | undefined {
	for (const key of keys) {
		const value = params[key];
		if (typeof value === 'string') {
			return value;
		}
	}
	return undefined;
}

export function createCoreAgentToolErrorResult(message: string): IToolResult {
	return {
		...createToolSimpleTextResult(message),
		toolResultError: message,
	};
}

export function formatMissingParameterError(
	toolName: string,
	paramName: string,
	expectedExample: string,
	shortExample?: string,
): string {
	let message = `Missing required parameter "${paramName}". Expected: \`${expectedExample}\`.`;
	if (shortExample) {
		message += ` Example: \`${shortExample}\`.`;
	}
	return message;
}

export interface ITruncatedToolOutput {
	readonly text: string;
	readonly truncated: boolean;
	readonly omittedLineCount?: number;
}

export function truncateToolOutputText(
	lines: readonly string[],
	options: {
		maxLines: number;
		maxChars: number;
		truncatedMessage: string;
	},
): ITruncatedToolOutput {
	const included: string[] = [];
	let charCount = 0;
	let truncated = false;
	const totalLines = lines.length;

	for (let i = 0; i < lines.length; i++) {
		if (included.length >= options.maxLines) {
			truncated = true;
			break;
		}
		const line = lines[i]!;
		const separatorLength = included.length > 0 ? 1 : 0;
		if (charCount + separatorLength + line.length > options.maxChars) {
			truncated = true;
			break;
		}
		included.push(line);
		charCount += separatorLength + line.length;
	}

	if (!truncated) {
		return { text: included.join('\n'), truncated: false };
	}

	const omittedLineCount = totalLines - included.length;
	const suffix = omittedLineCount > 0
		? `\n\n${options.truncatedMessage} (${omittedLineCount} more line${omittedLineCount === 1 ? '' : 's'} omitted)`
		: `\n\n${options.truncatedMessage}`;
	return {
		text: included.join('\n') + suffix,
		truncated: true,
		omittedLineCount,
	};
}

export function resolveCoreAgentToolPath(
	path: string,
	workingDirectory: URI | undefined,
	workspaceService: IWorkspaceContextService,
): URI {
	const trimmed = path.trim();
	if (!trimmed) {
		throw new Error('Path is required.');
	}

	if (trimmed.startsWith('file://')) {
		return URI.parse(trimmed);
	}

	if (trimmed.startsWith('/')) {
		return URI.file(trimmed);
	}

	const base = workingDirectory ?? workspaceService.getWorkspace().folders[0]?.uri;
	if (!base) {
		return URI.file(trimmed);
	}

	return URI.joinPath(base, trimmed);
}

export function clampLineRange(lineCount: number, offset = 1, limit = 2000): { start: number; end: number } {
	const start = Math.max(1, offset);
	const end = Math.min(lineCount, start + Math.max(1, limit) - 1);
	return { start, end };
}

export function formatFileContentsWithLineNumbers(lines: string[], startLine: number): string {
	return lines.map((line, index) => `${startLine + index}|${line}`).join('\n');
}
