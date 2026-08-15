import { IIndexImportEntry, IIndexItemEntry, IIndexRangedText, INDEX_SECTION_HEADERS, INDEX_SECTION_ORDER, IndexChildKind, IndexEntry, IndexSection } from './indexEntries.js';
import { formatRange, TRUNCATED_SUFFIX, wrapCsv } from './indexNodeUtils.js';

const TRUNCATED_INFIX = ' more truncated]';

interface IImportTrieNode {
	children: Map<string, IImportTrieNode>;
	isLeaf: boolean;
	keys: string[];
}

export interface IFormatSkeletonOptions {
	readonly testLines?: readonly number[];
	readonly moduleDoc?: { readonly startLine: number; readonly endLine: number };
	readonly importSeparator?: string;
}

export function formatSkeleton(entries: readonly IndexEntry[], options: IFormatSkeletonOptions = {}): string {
	const out: string[] = [];
	const importSeparator = options.importSeparator ?? '/';

	if (options.moduleDoc) {
		out.push(`module doc: ${formatRange(options.moduleDoc.startLine, options.moduleDoc.endLine)}`);
	}

	const grouped = new Map<IndexSection, IndexEntry[]>();
	for (const entry of entries) {
		const list = grouped.get(entry.section) ?? [];
		list.push(entry);
		grouped.set(entry.section, list);
	}

	for (const section of INDEX_SECTION_ORDER) {
		const items = grouped.get(section);
		if (!items?.length) {
			continue;
		}
		if (out.length > 0) {
			out.push('');
		}
		if (section === IndexSection.Import) {
			emitImportSection(out, items.filter((e): e is IIndexImportEntry => e.kind === 'import'), importSeparator);
		} else if (section === IndexSection.Module) {
			out.push(`${INDEX_SECTION_HEADERS[section]} ${itemsRange(items)}`);
			const names = items.filter((e): e is IIndexItemEntry => e.kind === 'item').map(e => e.text);
			out.push(...wrapCsv(names, ' '));
		} else {
			out.push(INDEX_SECTION_HEADERS[section]);
			for (const entry of items) {
				if (entry.kind === 'item') {
					renderItemLines(entry, out, 2);
				}
			}
		}
	}

	if (options.testLines?.length) {
		if (out.length > 0) {
			out.push('');
		}
		out.push(`tests: ${linesRange(options.testLines)}`);
	}

	if (out.length === 0) {
		return '';
	}
	return out.join('\n') + '\n';
}

function emitImportSection(out: string[], items: readonly IIndexImportEntry[], importSeparator: string): void {
	out.push(`imports: ${itemsRange(items)}`);
	const keywordOrder: string[] = [];
	const keywordTries = new Map<string, IImportTrieNode>();
	for (const entry of items) {
		const keyword = entry.keyword ?? 'import';
		if (!keywordTries.has(keyword)) {
			keywordTries.set(keyword, newTrie());
			keywordOrder.push(keyword);
		}
		const trie = keywordTries.get(keyword)!;
		for (const path of entry.paths) {
			trieInsert(trie, path);
		}
	}
	keywordOrder.sort();
	for (const keyword of keywordOrder) {
		const lines = renderChildren(keywordTries.get(keyword)!, importSeparator);
		if (keyword === 'import') {
			for (const line of lines) {
				out.push(` ${line}`);
			}
		} else {
			for (const line of lines) {
				out.push(` ${keyword}: ${line}`);
			}
		}
	}
}

function renderItemLines(entry: IIndexItemEntry, out: string[], indent: number): void {
	const prefix = ' '.repeat(indent);
	for (const attr of entry.attrs) {
		out.push(prefix + attr);
	}
	const range = formatRange(entry.lineStart, entry.lineEnd);
	emitBodyWithRange(prefix + entry.text, range, out);
	if (entry.childKind === IndexChildKind.Brief && entry.children.length > 0) {
		const children = [...entry.children];
		const last = children.at(-1);
		const hasTrunc = typeof last === 'string' && endsWithTruncation(last);
		if (hasTrunc) {
			children.pop();
		}
		const csvItems = children.map(child => {
			if (typeof child === 'string') {
				return child;
			}
			if (child.kind === 'ranged') {
				return `${child.body} ${child.range}`;
			}
			return child.text;
		});
		out.push(...wrapCsv(csvItems, prefix + ' '));
		if (hasTrunc && typeof last === 'string') {
			out.push(prefix + ' ' + last);
		}
		return;
	}
	for (const child of entry.children) {
		if (typeof child === 'string') {
			out.push(prefix + ' ' + child);
		} else if (child.kind === 'ranged') {
			emitBodyWithRange(`${prefix} ${child.body}`, child.range, out);
		} else {
			renderItemLines(child, out, indent + 2);
		}
	}
}

function emitBodyWithRange(body: string, range: string, out: string[]): void {
	if (body.includes('\n')) {
		const lines = body.split('\n');
		for (let i = 0; i < lines.length; i++) {
			out.push(i === 0 ? `${lines[i]} ${range}` : lines[i]!);
		}
		return;
	}
	out.push(`${body} ${range}`);
}

function endsWithTruncation(value: string): boolean {
	return value.endsWith(TRUNCATED_SUFFIX) || (value.startsWith('[') && value.endsWith(TRUNCATED_INFIX));
}

function itemsRange(items: readonly { lineStart: number; lineEnd: number }[]): string {
	let lo = Number.POSITIVE_INFINITY;
	let hi = 0;
	for (const item of items) {
		if (item.lineStart < lo) {
			lo = item.lineStart;
		}
		if (item.lineEnd > hi) {
			hi = item.lineEnd;
		}
	}
	return formatRange(lo, hi);
}

function linesRange(lines: readonly number[]): string {
	let lo = Number.POSITIVE_INFINITY;
	let hi = 0;
	for (const line of lines) {
		if (line < lo) {
			lo = line;
		}
		if (line > hi) {
			hi = line;
		}
	}
	return formatRange(lo, hi);
}

function newTrie(): IImportTrieNode {
	return { children: new Map(), isLeaf: false, keys: [] };
}

function trieInsert(trie: IImportTrieNode, segments: readonly string[]): void {
	let node = trie;
	for (const segment of segments) {
		let child = node.children.get(segment);
		if (!child) {
			child = newTrie();
			node.children.set(segment, child);
			node.keys.push(segment);
		}
		node = child;
	}
	node.isLeaf = true;
}

function renderChildren(trie: IImportTrieNode, sep: string): string[] {
	const result: string[] = [];
	const keys = [...new Set(trie.keys)].sort();
	for (const segment of keys) {
		result.push(...renderNode(segment, trie.children.get(segment)!, sep));
	}
	return result;
}

function renderNode(segment: string, node: IImportTrieNode, sep: string): string[] {
	if (node.children.size === 0) {
		return [segment];
	}
	const rendered = renderChildren(node, sep);
	if (node.isLeaf) {
		return [segment, ...rendered.map(item => segment + sep + item)];
	}
	if (rendered.length === 1) {
		return [segment + sep + rendered[0]];
	}
	return [`${segment}${sep}{${rendered.join(', ')}}`];
}

export function ranged(body: string, range: string): IIndexRangedText {
	return { kind: 'ranged', body, range };
}
