import { formatFileContentsWithLineNumbers } from './coreAgentToolUtils.js';

export const CORE_AGENT_EDIT_SNIPPET_CONTEXT_LINES = 4;
export const CORE_AGENT_EDIT_CANDIDATE_CONTEXT_LINES = 2;
export const CORE_AGENT_EDIT_MAX_CANDIDATES = 5;
export const CORE_AGENT_EDIT_MAX_SNIPPET_LINES = 48;
export const CORE_AGENT_EDIT_DO_NOT_REREAD = 'Do not re-read this file unless a later edit fails.';

export function lineNumberAtOffset(content: string, offset: number): number {
	if (offset <= 0) {
		return 1;
	}
	return content.slice(0, Math.min(offset, content.length)).split('\n').length;
}

export function formatSnippetAroundLines(content: string, startLine: number, endLine: number, contextLines = CORE_AGENT_EDIT_SNIPPET_CONTEXT_LINES): string {
	const lines = content.split('\n');
	if (lines.length === 0) {
		return '';
	}
	const start = Math.max(1, startLine - contextLines);
	let end = Math.min(lines.length, Math.max(startLine, endLine) + contextLines);
	if (end - start + 1 > CORE_AGENT_EDIT_MAX_SNIPPET_LINES) {
		end = Math.min(lines.length, start + CORE_AGENT_EDIT_MAX_SNIPPET_LINES - 1);
	}
	return formatFileContentsWithLineNumbers(lines.slice(start - 1, end), start);
}

export function formatSuccessfulReplacementDetails(updated: string, replacementStart: number, newString: string): string {
	const startLine = lineNumberAtOffset(updated, replacementStart);
	const endOffset = replacementStart + Math.max(newString.length, 0);
	const endLine = newString.length === 0 ? startLine : lineNumberAtOffset(updated, endOffset);
	return formatSnippetAroundLines(updated, startLine, endLine);
}

export function formatOccurrenceSnippets(content: string, needle: string, max = CORE_AGENT_EDIT_MAX_CANDIDATES): string {
	if (!needle) {
		return '';
	}
	const parts: string[] = [];
	let from = 0;
	for (let n = 1; n <= max; n++) {
		const idx = content.indexOf(needle, from);
		if (idx < 0) {
			break;
		}
		const startLine = lineNumberAtOffset(content, idx);
		const endLine = lineNumberAtOffset(content, idx + needle.length);
		parts.push(`Match ${n} at line ${startLine}:\n${formatSnippetAroundLines(content, startLine, endLine, CORE_AGENT_EDIT_CANDIDATE_CONTEXT_LINES)}`);
		from = idx + Math.max(needle.length, 1);
	}
	return parts.join('\n\n');
}

export function formatNotFoundHint(content: string, oldString: string): string {
	const lines = content.split('\n');
	const probe = oldString.split('\n').map(line => line.trim()).find(line => line.length >= 6) ?? oldString.trim().slice(0, 40);
	if (!probe) {
		return `File has ${lines.length} line${lines.length === 1 ? '' : 's'}. Retry with a unique oldString from the last read.`;
	}
	const hits: number[] = [];
	for (let i = 0; i < lines.length; i++) {
		if (lines[i]!.includes(probe)) {
			hits.push(i + 1);
		}
	}
	if (hits.length === 0) {
		return `No line contains ${JSON.stringify(probe.slice(0, 80))}. File has ${lines.length} lines. Retry with a unique oldString from the last read — do not re-read the whole file.`;
	}
	const snippets = hits.slice(0, CORE_AGENT_EDIT_MAX_CANDIDATES).map(line => formatSnippetAroundLines(content, line, line, CORE_AGENT_EDIT_CANDIDATE_CONTEXT_LINES));
	return `Closest lines containing ${JSON.stringify(probe.slice(0, 80))}:\n${snippets.join('\n\n')}`;
}
