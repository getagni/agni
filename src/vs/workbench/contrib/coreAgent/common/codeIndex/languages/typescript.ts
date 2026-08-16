import { ICodeIndexLanguage } from '../codeIndexLanguage.js';
import { IndexEntry, IndexSection, newImportEntry, newItemEntry } from '../indexEntries.js';
import { compactWs, FIELD_TRUNCATE_THRESHOLD, findChild, formatRange, truncatedMsg, truncate } from '../indexNodeUtils.js';
import { IIndexSyntaxNode } from '../indexSyntaxNode.js';
import { ranged } from '../skeletonFormatter.js';

function returnType(node: IIndexSyntaxNode): string {
	const text = node.text;
	return text.startsWith(':') ? text : `: ${text}`;
}

function exportPrefix(node: IIndexSyntaxNode): string {
	return node.parent()?.type === 'export_statement' ? 'export ' : '';
}

function classMemberSig(node: IIndexSyntaxNode): string {
	const name = node.field('name')[0]?.text ?? '_';
	const params = node.field('parameters')[0]?.text ?? '';
	const ret = node.field('return_type')[0];
	return name + params + (ret ? returnType(ret) : '');
}

function extractImport(node: IIndexSyntaxNode): IndexEntry {
	let cleaned = node.text.match(/^import (.+)/s)?.[1] ?? node.text;
	cleaned = cleaned.replace(/;\s*$/, '');
	return newImportEntry(node, [[cleaned]]);
}

function extractClass(node: IIndexSyntaxNode): IndexEntry | undefined {
	const name = node.field('name')[0]?.text;
	const body = node.field('body')[0];
	if (!name || !body) {
		return undefined;
	}
	const methods: Array<ReturnType<typeof ranged> | string> = [];
	let fieldCount = 0;
	for (const child of body.children()) {
		if (child.type === 'method_definition') {
			methods.push(ranged(classMemberSig(child), formatRange(child.startLine, child.endLine)));
		} else if (child.type === 'public_field_definition' || child.type === 'property_definition') {
			fieldCount++;
			if (fieldCount <= FIELD_TRUNCATE_THRESHOLD) {
				methods.push(ranged(classMemberSig(child), formatRange(child.startLine, child.endLine)));
			}
		}
	}
	if (fieldCount > FIELD_TRUNCATE_THRESHOLD) {
		methods.push(truncatedMsg(fieldCount));
	}
	const entry = newItemEntry(IndexSection.Class, node, exportPrefix(node) + name);
	entry.children = methods;
	return entry;
}

function extractFunction(node: IIndexSyntaxNode): IndexEntry | undefined {
	const name = node.field('name')[0]?.text;
	if (!name) {
		return undefined;
	}
	const params = node.field('parameters')[0]?.text ?? '()';
	const ret = node.field('return_type')[0];
	return newItemEntry(IndexSection.Function, node, compactWs(exportPrefix(node) + name + params + (ret ? returnType(ret) : '')));
}

function extractInterface(node: IIndexSyntaxNode): IndexEntry | undefined {
	const name = node.field('name')[0]?.text;
	const body = node.field('body')[0];
	if (!name || !body) {
		return undefined;
	}
	const fields: string[] = [];
	for (const child of body.children()) {
		if (child.type === 'property_signature' || child.type === 'method_signature') {
			fields.push(child.text.replace(/[,;]\s*$/, ''));
		}
	}
	const entry = newItemEntry(IndexSection.Type, node, `${exportPrefix(node)}interface ${name}`);
	entry.children = fields;
	return entry;
}

function extractTypeAlias(node: IIndexSyntaxNode): IndexEntry | undefined {
	const name = node.field('name')[0]?.text;
	if (!name) {
		return undefined;
	}
	const value = node.field('value')[0];
	const valueStr = value ? ` = ${truncate(value.text, 80)}` : '';
	return newItemEntry(IndexSection.Type, node, `${exportPrefix(node)}type ${name}${valueStr}`);
}

function extractEnum(node: IIndexSyntaxNode): IndexEntry | undefined {
	const name = node.field('name')[0]?.text;
	if (!name) {
		return undefined;
	}
	return newItemEntry(IndexSection.Type, node, `${exportPrefix(node)}enum ${name}`);
}

function extractConst(node: IIndexSyntaxNode): IndexEntry | undefined {
	const decl = findChild(node, 'variable_declarator');
	if (!decl) {
		return undefined;
	}
	const name = decl.field('name')[0]?.text;
	if (!name) {
		return undefined;
	}
	const typeNode = decl.field('type')[0];
	const value = decl.field('value')[0];
	const typeStr = typeNode ? returnType(typeNode) : '';
	const valueStr = value ? ` = ${truncate(value.text, 60)}` : '';
	return newItemEntry(IndexSection.Constant, node, `${exportPrefix(node)}${name}${typeStr}${valueStr}`);
}

function extractLexicalDeclaration(node: IIndexSyntaxNode): IndexEntry | undefined {
	const first = node.child(0);
	if (!first || first.text !== 'const') {
		return undefined;
	}
	return extractConst(node);
}

function extractExportStatement(node: IIndexSyntaxNode): IndexEntry | undefined {
	for (const child of node.children()) {
		switch (child.type) {
			case 'class_declaration':
				return extractClass(child);
			case 'function_declaration':
				return extractFunction(child);
			case 'interface_declaration':
				return extractInterface(child);
			case 'type_alias_declaration':
				return extractTypeAlias(child);
			case 'lexical_declaration':
				return extractLexicalDeclaration(child);
			case 'enum_declaration':
				return extractEnum(child);
		}
	}
	return undefined;
}

function extractNode(node: IIndexSyntaxNode): IndexEntry[] {
	switch (node.type) {
		case 'import_statement':
			return [extractImport(node)];
		case 'class_declaration': {
			const entry = extractClass(node);
			return entry ? [entry] : [];
		}
		case 'function_declaration': {
			const entry = extractFunction(node);
			return entry ? [entry] : [];
		}
		case 'interface_declaration': {
			const entry = extractInterface(node);
			return entry ? [entry] : [];
		}
		case 'type_alias_declaration': {
			const entry = extractTypeAlias(node);
			return entry ? [entry] : [];
		}
		case 'enum_declaration': {
			const entry = extractEnum(node);
			return entry ? [entry] : [];
		}
		case 'lexical_declaration': {
			const entry = extractLexicalDeclaration(node);
			return entry ? [entry] : [];
		}
		case 'export_statement': {
			const entry = extractExportStatement(node);
			return entry ? [entry] : [];
		}
		default:
			return [];
	}
}

export const typescriptIndexLanguage: ICodeIndexLanguage = {
	importSeparator: '/',
	extractNodes: (node, _attrs) => extractNode(node),
	isDocComment: node => node.type === 'comment' && node.text.startsWith('/**'),
};
