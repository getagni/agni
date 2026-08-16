import { IIndexSyntaxNode } from './indexSyntaxNode.js';

export const FIELD_TRUNCATE_THRESHOLD = 8;
export const LINE_WRAP_THRESHOLD = 120;
export const TRUNCATED_SUFFIX = '[truncated]';

export function findChild(node: IIndexSyntaxNode, type: string): IIndexSyntaxNode | undefined {
	for (const child of node.children()) {
		if (child.type === type) {
			return child;
		}
	}
	return undefined;
}

export function compactWs(value: string): string {
	return value.replace(/\s+/g, ' ');
}

export function truncate(value: string, max: number): string {
	if (value.length <= max) {
		return value;
	}
	const boundary = Math.max(0, max - 11);
	const cut = value.slice(0, boundary);
	if (cut.includes('\n')) {
		return cut + '\n' + TRUNCATED_SUFFIX;
	}
	return cut + TRUNCATED_SUFFIX;
}

export function truncatedMsg(total: number): string {
	return `[${total - FIELD_TRUNCATE_THRESHOLD} more truncated]`;
}

export function formatRange(start: number, end: number): string {
	if (start === end) {
		return `[${start}]`;
	}
	return `[${start}-${end}]`;
}

export function prefixed(vis: string, rest: string): string {
	if (!vis) {
		return rest;
	}
	return `${vis} ${rest}`;
}

export function wrapCsv(items: readonly string[], indent: string): string[] {
	const lines: string[] = [];
	let current = indent;
	for (let i = 0; i < items.length; i++) {
		const item = items[i]!;
		const addition = i === 0 ? item : `, ${item}`;
		if (i > 0 && current.length + addition.length > LINE_WRAP_THRESHOLD) {
			lines.push(current);
			current = indent + item;
		} else {
			current += addition;
		}
	}
	if (/\S/.test(current)) {
		lines.push(current);
	}
	return lines;
}
