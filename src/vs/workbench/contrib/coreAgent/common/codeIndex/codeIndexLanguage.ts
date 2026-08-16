import { IIndexSyntaxNode } from './indexSyntaxNode.js';
import { IndexEntry } from './indexEntries.js';

export interface ICodeIndexLanguage {
	readonly importSeparator: string;
	extractNodes(node: IIndexSyntaxNode, attrs: readonly IIndexSyntaxNode[]): IndexEntry[];
	isDocComment?(node: IIndexSyntaxNode): boolean;
	isModuleDoc?(node: IIndexSyntaxNode): boolean;
	isAttr?(node: IIndexSyntaxNode): boolean;
	isTestNode?(node: IIndexSyntaxNode, attrs: readonly IIndexSyntaxNode[]): boolean;
}

export function collectPrecedingAttrs(node: IIndexSyntaxNode, isAttr: ((n: IIndexSyntaxNode) => boolean) | undefined): IIndexSyntaxNode[] {
	if (!isAttr) {
		return [];
	}
	const attrs: IIndexSyntaxNode[] = [];
	let prev = node.prevSibling();
	while (prev) {
		if (isAttr(prev)) {
			attrs.push(prev);
			prev = prev.prevSibling();
		} else {
			break;
		}
	}
	return attrs.reverse();
}

export function docCommentStartLine(
	node: IIndexSyntaxNode,
	isDocComment: (n: IIndexSyntaxNode) => boolean,
	isAttr: ((n: IIndexSyntaxNode) => boolean) | undefined,
): number | undefined {
	let earliest: number | undefined;
	let prev = node.prevSibling();
	while (prev) {
		if (isAttr?.(prev)) {
			prev = prev.prevSibling();
		} else if (isDocComment(prev)) {
			earliest = prev.startLine;
			prev = prev.prevSibling();
		} else {
			break;
		}
	}
	return earliest;
}

export function detectModuleDoc(
	root: IIndexSyntaxNode,
	isModuleDoc: ((n: IIndexSyntaxNode) => boolean) | undefined,
	isAttr: ((n: IIndexSyntaxNode) => boolean) | undefined,
): { startLine: number; endLine: number } | undefined {
	if (!isModuleDoc) {
		return undefined;
	}
	let startLine: number | undefined;
	let endLine: number | undefined;
	for (const child of root.children()) {
		if (isModuleDoc(child)) {
			if (startLine === undefined) {
				startLine = child.startLine;
			}
			endLine = child.endLine;
		} else if (!(isAttr?.(child)) && !child.isExtra) {
			break;
		}
	}
	if (startLine !== undefined && endLine !== undefined) {
		return { startLine, endLine };
	}
	return undefined;
}
