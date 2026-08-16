/**
 * Language-agnostic CST node used by code-index extractors.
 * Callers must only read `text` on small nodes (names, params, signatures), never on function/class bodies.
 */
export interface IIndexSyntaxNode {
	readonly type: string;
	readonly text: string;
	readonly startLine: number;
	readonly endLine: number;
	readonly isExtra: boolean;
	child(index: number): IIndexSyntaxNode | undefined;
	children(): readonly IIndexSyntaxNode[];
	field(name: string): readonly IIndexSyntaxNode[];
	prevSibling(): IIndexSyntaxNode | undefined;
	parent(): IIndexSyntaxNode | undefined;
}
