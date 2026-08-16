export const enum IndexSection {
	Import = 1,
	Module,
	Constant,
	Type,
	Trait,
	Impl,
	Function,
	Class,
	Macro,
}

export const INDEX_SECTION_HEADERS: Record<IndexSection, string> = {
	[IndexSection.Import]: 'imports:',
	[IndexSection.Module]: 'mod:',
	[IndexSection.Constant]: 'consts:',
	[IndexSection.Type]: 'types:',
	[IndexSection.Trait]: 'traits:',
	[IndexSection.Impl]: 'impls:',
	[IndexSection.Function]: 'fns:',
	[IndexSection.Class]: 'classes:',
	[IndexSection.Macro]: 'macros:',
};

export const INDEX_SECTION_ORDER: readonly IndexSection[] = [
	IndexSection.Import,
	IndexSection.Module,
	IndexSection.Constant,
	IndexSection.Type,
	IndexSection.Trait,
	IndexSection.Impl,
	IndexSection.Function,
	IndexSection.Class,
	IndexSection.Macro,
];

export const enum IndexChildKind {
	Detailed = 'detailed',
	Brief = 'brief',
}

export interface IIndexRangedText {
	readonly kind: 'ranged';
	readonly body: string;
	readonly range: string;
}

export interface IIndexItemEntry {
	readonly kind: 'item';
	section: IndexSection;
	lineStart: number;
	lineEnd: number;
	text: string;
	children: Array<string | IIndexRangedText | IIndexItemEntry>;
	attrs: string[];
	childKind: IndexChildKind;
}

export interface IIndexImportEntry {
	readonly kind: 'import';
	readonly section: IndexSection.Import;
	readonly lineStart: number;
	readonly lineEnd: number;
	readonly paths: readonly (readonly string[])[];
	readonly keyword?: string;
}

export type IndexEntry = IIndexItemEntry | IIndexImportEntry;

export function newItemEntry(section: IndexSection, node: { startLine: number; endLine: number }, text: string): IIndexItemEntry {
	return {
		kind: 'item',
		section,
		lineStart: node.startLine,
		lineEnd: node.endLine,
		text,
		children: [],
		attrs: [],
		childKind: IndexChildKind.Detailed,
	};
}

export function newImportEntry(
	node: { startLine: number; endLine: number },
	paths: readonly (readonly string[])[],
	keyword?: string,
): IIndexImportEntry {
	return {
		kind: 'import',
		section: IndexSection.Import,
		lineStart: node.startLine,
		lineEnd: node.endLine,
		paths,
		keyword,
	};
}
