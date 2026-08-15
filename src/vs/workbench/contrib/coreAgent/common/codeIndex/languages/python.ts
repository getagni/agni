import { ICodeIndexLanguage } from '../codeIndexLanguage.js';
import { IIndexItemEntry, IndexEntry, IndexSection, newImportEntry, newItemEntry } from '../indexEntries.js';
import { compactWs, findChild, formatRange, truncate } from '../indexNodeUtils.js';
import { IIndexSyntaxNode } from '../indexSyntaxNode.js';
import { ranged } from '../skeletonFormatter.js';

function isModuleDoc(node: IIndexSyntaxNode): boolean {
	if (node.type !== 'expression_statement') {
		return false;
	}
	const first = node.child(0);
	return first?.type === 'string' && first.text.startsWith('"""');
}

function extractImport(node: IIndexSyntaxNode): IndexEntry {
	let cleaned = node.text.match(/^import (.+)/)?.[1] ?? node.text.match(/^from (.+)/)?.[1] ?? node.text;
	cleaned = cleaned.trim();
	const fromImport = cleaned.match(/^(.+) import (.+)$/);
	if (fromImport) {
		const baseParts = fromImport[1]!.split('.').filter(Boolean);
		const names = fromImport[2]!.split(',').map(n => n.trim());
		const paths = names.map(name => [...baseParts, name]);
		return newImportEntry(node, paths);
	}
	return newImportEntry(node, [cleaned.split('.').filter(Boolean)]);
}

function extractClass(node: IIndexSyntaxNode): IIndexItemEntry | undefined {
	const name = node.field('name')[0]?.text;
	const body = node.field('body')[0];
	if (!name || !body) {
		return undefined;
	}
	const methods: Array<string | ReturnType<typeof ranged>> = [];
	for (const child of body.children()) {
		let fnNode: IIndexSyntaxNode | undefined;
		let decorated = false;
		if (child.type === 'decorated_definition') {
			fnNode = findChild(child, 'function_definition');
			decorated = true;
		} else if (child.type === 'function_definition') {
			fnNode = child;
		}
		if (!fnNode) {
			continue;
		}
		const fnName = fnNode.field('name')[0]?.text ?? '_';
		const params = fnNode.field('parameters')[0]?.text ?? '()';
		const ret = fnNode.field('return_type')[0];
		const retStr = ret ? ` -> ${ret.text}` : '';
		if (decorated) {
			for (const dec of child.children()) {
				if (dec.type === 'decorator') {
					methods.push(dec.text);
				}
			}
		}
		methods.push(ranged(compactWs(fnName + params + retStr), formatRange(fnNode.startLine, fnNode.endLine)));
	}
	const entry = newItemEntry(IndexSection.Class, node, name);
	entry.children = methods;
	return entry;
}

function extractFunction(node: IIndexSyntaxNode): IndexEntry | undefined {
	let actual = node;
	if (node.type === 'decorated_definition') {
		const inner = findChild(node, 'function_definition');
		if (!inner) {
			return undefined;
		}
		actual = inner;
	}
	const name = actual.field('name')[0]?.text;
	if (!name) {
		return undefined;
	}
	const params = actual.field('parameters')[0]?.text ?? '()';
	const ret = actual.field('return_type')[0];
	const retStr = ret ? ` -> ${ret.text}` : '';
	return newItemEntry(IndexSection.Function, node, compactWs(name + params + retStr));
}

function extractAssignment(node: IIndexSyntaxNode): IndexEntry | undefined {
	const left = node.child(0);
	if (!left) {
		return undefined;
	}
	const name = left.text;
	if (!/^[A-Z_]+$/.test(name)) {
		return undefined;
	}
	let foundEq = false;
	let value: IIndexSyntaxNode | undefined;
	for (let i = 0; i < 16; i++) {
		const child = node.child(i);
		if (!child) {
			break;
		}
		if (foundEq) {
			value = child;
			break;
		}
		if (child.text === '=') {
			foundEq = true;
		}
	}
	const valueStr = value ? ` = ${truncate(value.text, 60)}` : '';
	return newItemEntry(IndexSection.Constant, node, name + valueStr);
}

function extractNodes(node: IIndexSyntaxNode, _attrs: readonly IIndexSyntaxNode[]): IndexEntry[] {
	switch (node.type) {
		case 'import_statement':
		case 'import_from_statement':
			return [extractImport(node)];
		case 'class_definition': {
			const entry = extractClass(node);
			return entry ? [entry] : [];
		}
		case 'function_definition': {
			const entry = extractFunction(node);
			return entry ? [entry] : [];
		}
		case 'decorated_definition': {
			const inner = findChild(node, 'class_definition') ?? findChild(node, 'function_definition');
			if (inner?.type === 'class_definition') {
				const entry = extractClass(inner);
				if (entry) {
					entry.lineStart = node.startLine;
				}
				return entry ? [entry] : [];
			}
			if (inner) {
				const entry = extractFunction(node);
				return entry ? [entry] : [];
			}
			return [];
		}
		case 'expression_statement': {
			const first = node.child(0);
			if (first?.type === 'assignment') {
				const entry = extractAssignment(first);
				return entry ? [entry] : [];
			}
			return [];
		}
		default:
			return [];
	}
}

export const pythonIndexLanguage: ICodeIndexLanguage = {
	importSeparator: '.',
	extractNodes,
	isModuleDoc,
};
