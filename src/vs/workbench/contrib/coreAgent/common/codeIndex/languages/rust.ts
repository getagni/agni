import { ICodeIndexLanguage } from '../codeIndexLanguage.js';
import { IndexChildKind, IndexEntry, IndexSection, newImportEntry, newItemEntry } from '../indexEntries.js';
import { compactWs, FIELD_TRUNCATE_THRESHOLD, findChild, formatRange, prefixed, truncatedMsg } from '../indexNodeUtils.js';
import { IIndexSyntaxNode } from '../indexSyntaxNode.js';
import { ranged } from '../skeletonFormatter.js';

function visPrefix(node: IIndexSyntaxNode): string {
	for (const child of node.children()) {
		if (child.type === 'visibility_modifier') {
			return child.text;
		}
	}
	return '';
}

function relevantAttrTexts(attrs: readonly IIndexSyntaxNode[]): string[] {
	const result: string[] = [];
	for (const attr of attrs) {
		const text = attr.text;
		if (text.includes('derive') || text.includes('cfg')) {
			result.push(text);
		}
	}
	return result;
}

function fnSignature(node: IIndexSyntaxNode): string | undefined {
	const name = node.field('name')[0]?.text;
	if (!name) {
		return undefined;
	}
	const params = findChild(node, 'parameters')?.text ?? '()';
	const retNode = node.field('return_type')[0];
	let ret = '';
	if (retNode) {
		const text = retNode.text;
		ret = text.startsWith('->') ? ` ${text}` : ` -> ${text}`;
	}
	return compactWs(name + params + ret);
}

function expandImport(text: string, sep: string): string[][] {
	const results: string[][] = [];
	const stack: { prefix: string[]; remaining: string }[] = [{ prefix: [], remaining: text.trim() }];
	while (stack.length) {
		const top = stack.pop()!;
		if (!top.remaining) {
			if (top.prefix.length) {
				results.push(top.prefix);
			}
			continue;
		}
		const pos = findSep(top.remaining, sep);
		if (pos === undefined) {
			results.push([...top.prefix, top.remaining]);
			continue;
		}
		const segment = top.remaining.slice(0, pos);
		const rest = top.remaining.slice(pos + sep.length);
		const newPrefix = [...top.prefix, segment];
		const inner = rest.match(/^{(.*)}$/);
		if (inner) {
			for (const item of splitTopLevel(inner[1]!, ',').reverse()) {
				stack.push({ prefix: [...newPrefix], remaining: item });
			}
		} else {
			stack.push({ prefix: newPrefix, remaining: rest });
		}
	}
	return results;
}

function findSep(text: string, sep: string): number | undefined {
	let depth = 0;
	for (let i = 0; i < text.length; i++) {
		const c = text[i];
		if (c === '{') {
			depth++;
		} else if (c === '}') {
			if (depth > 0) {
				depth--;
			}
		} else if (depth === 0 && text.slice(i, i + sep.length) === sep) {
			return i;
		}
	}
	return undefined;
}

function splitTopLevel(text: string, delim: string): string[] {
	const results: string[] = [];
	let depth = 0;
	let start = 0;
	for (let i = 0; i < text.length; i++) {
		const c = text[i];
		if (c === '{') {
			depth++;
		} else if (c === '}') {
			if (depth > 0) {
				depth--;
			}
		} else if (c === delim && depth === 0) {
			results.push(text.slice(start, i).trim());
			start = i + 1;
		}
	}
	const last = text.slice(start).trim();
	if (last) {
		results.push(last);
	}
	return results;
}

function extractFields(node: IIndexSyntaxNode): string[] {
	const body = findChild(node, 'field_declaration_list') ?? findChild(node, 'enum_variant_list');
	if (!body) {
		return [];
	}
	const fields: string[] = [];
	let total = 0;
	for (const child of body.children()) {
		if (child.type === 'field_declaration') {
			total++;
			const vis = visPrefix(child);
			const fname = child.field('name')[0]?.text ?? '_';
			const ftype = child.field('type')[0]?.text ?? '_';
			if (total <= FIELD_TRUNCATE_THRESHOLD || vis) {
				fields.push(prefixed(vis, `${fname}: ${ftype}`));
			}
		} else if (child.type === 'enum_variant') {
			total++;
			if (total <= FIELD_TRUNCATE_THRESHOLD) {
				fields.push(child.field('name')[0]?.text ?? '_');
			}
		}
	}
	if (total > FIELD_TRUNCATE_THRESHOLD && fields.length < total) {
		fields.push(truncatedMsg(total));
	}
	return fields;
}

function extractMethods(node: IIndexSyntaxNode, includeVis: boolean): Array<ReturnType<typeof ranged>> {
	const body = findChild(node, 'declaration_list');
	if (!body) {
		return [];
	}
	const methods: Array<ReturnType<typeof ranged>> = [];
	for (const child of body.children()) {
		if (child.type === 'function_item' || child.type === 'function_signature_item') {
			const sig = fnSignature(child);
			if (!sig) {
				continue;
			}
			const range = formatRange(child.startLine, child.endLine);
			methods.push(ranged(includeVis ? prefixed(visPrefix(child), sig) : sig, range));
		}
	}
	return methods;
}

function extractNodes(node: IIndexSyntaxNode, attrs: readonly IIndexSyntaxNode[]): IndexEntry[] {
	const kind = node.type;
	if (kind === 'use_declaration') {
		const tree = findChild(node, 'use_declaration') ?? node;
		const argument = findChild(tree, 'scoped_identifier')
			?? findChild(tree, 'use_wildcard')
			?? findChild(tree, 'use_list')
			?? findChild(tree, 'scoped_use_list')
			?? findChild(tree, 'identifier');
		const text = argument
			? argument.text
			: (node.text.match(/^use (.*?);?$/)?.[1] ?? node.text.replace(/;$/, ''));
		return [newImportEntry(node, expandImport(text, '::'))];
	}
	if (kind === 'struct_item' || kind === 'enum_item' || kind === 'union_item') {
		const name = node.field('name')[0]?.text;
		if (!name) {
			return [];
		}
		const generics = findChild(node, 'type_parameters')?.text ?? '';
		const kindStr = kind.replace('_item', '').replace('_definition', '');
		const entry = newItemEntry(IndexSection.Type, node, prefixed(visPrefix(node), `${kindStr} ${name}${generics}`));
		entry.children = extractFields(node);
		entry.attrs = relevantAttrTexts(attrs);
		if (findChild(node, 'enum_variant_list')) {
			entry.childKind = IndexChildKind.Brief;
		}
		return [entry];
	}
	if (kind === 'function_item') {
		const sig = fnSignature(node);
		if (!sig) {
			return [];
		}
		return [newItemEntry(IndexSection.Function, node, prefixed(visPrefix(node), sig))];
	}
	if (kind === 'trait_item') {
		const name = node.field('name')[0]?.text;
		if (!name) {
			return [];
		}
		const generics = findChild(node, 'type_parameters')?.text ?? '';
		const entry = newItemEntry(IndexSection.Trait, node, prefixed(visPrefix(node), name + generics));
		entry.children = extractMethods(node, false);
		return [entry];
	}
	if (kind === 'impl_item') {
		const typeNode = node.field('type')[0] ?? findChild(node, 'type_identifier');
		if (!typeNode) {
			return [];
		}
		const typeName = typeNode.text;
		const traitNode = node.field('trait')[0];
		const text = traitNode ? `${traitNode.text} for ${typeName}` : typeName;
		const entry = newItemEntry(IndexSection.Impl, node, text);
		entry.children = extractMethods(node, true);
		return [entry];
	}
	if (kind === 'const_item' || kind === 'static_item') {
		const name = node.field('name')[0]?.text;
		if (!name) {
			return [];
		}
		const typeNode = node.field('type')[0];
		const typeStr = typeNode ? `: ${typeNode.text}` : '';
		const prefix = kind === 'static_item' ? 'static ' : '';
		return [newItemEntry(IndexSection.Constant, node, prefixed(visPrefix(node), prefix + name + typeStr))];
	}
	if (kind === 'mod_item') {
		const name = node.field('name')[0]?.text;
		if (!name) {
			return [];
		}
		return [newItemEntry(IndexSection.Module, node, prefixed(visPrefix(node), name))];
	}
	if (kind === 'macro_definition') {
		const name = node.field('name')[0]?.text;
		if (!name) {
			return [];
		}
		return [newItemEntry(IndexSection.Macro, node, `${name}!`)];
	}
	if (kind === 'type_item') {
		const name = node.field('name')[0]?.text;
		if (!name) {
			return [];
		}
		const val = node.field('type')[0];
		const valStr = val ? ` = ${val.text}` : '';
		return [newItemEntry(IndexSection.Type, node, prefixed(visPrefix(node), `type ${name}${valStr}`))];
	}
	return [];
}

export const rustIndexLanguage: ICodeIndexLanguage = {
	importSeparator: '::',
	extractNodes,
	isAttr: node => node.type === 'attribute_item',
	isDocComment: node => node.type === 'line_comment' && node.text.startsWith('///') && !node.text.startsWith('////'),
	isModuleDoc: node => node.type === 'line_comment' && node.text.startsWith('//!'),
	isTestNode: (node, attrs) => {
		if (node.type !== 'mod_item' && node.type !== 'function_item') {
			return false;
		}
		for (const attr of attrs) {
			const text = attr.text;
			if (text === '#[test]' || text === '#[cfg(test)]' || text.endsWith('::test]')) {
				return true;
			}
		}
		return false;
	},
};
