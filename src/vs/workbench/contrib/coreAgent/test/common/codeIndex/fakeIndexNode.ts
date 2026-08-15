import { IIndexSyntaxNode } from '../../../common/codeIndex/indexSyntaxNode.js';

export class FakeIndexNode implements IIndexSyntaxNode {
	private readonly _children: FakeIndexNode[] = [];
	private readonly _fields = new Map<string, FakeIndexNode[]>();
	private _parent: FakeIndexNode | undefined;
	private _prev: FakeIndexNode | undefined;

	constructor(
		readonly type: string,
		readonly text: string,
		readonly startLine: number,
		readonly endLine: number = startLine,
		readonly isExtra = false,
	) { }

	add(child: FakeIndexNode, fieldName?: string): this {
		child._parent = this;
		if (this._children.length) {
			child._prev = this._children[this._children.length - 1];
		}
		this._children.push(child);
		if (fieldName) {
			const list = this._fields.get(fieldName) ?? [];
			list.push(child);
			this._fields.set(fieldName, list);
		}
		return this;
	}

	child(index: number): IIndexSyntaxNode | undefined {
		return this._children[index];
	}

	children(): readonly IIndexSyntaxNode[] {
		return this._children;
	}

	field(name: string): readonly IIndexSyntaxNode[] {
		return this._fields.get(name) ?? [];
	}

	prevSibling(): IIndexSyntaxNode | undefined {
		return this._prev;
	}

	parent(): IIndexSyntaxNode | undefined {
		return this._parent;
	}
}

export function ident(text: string, line: number, type = 'identifier'): FakeIndexNode {
	return new FakeIndexNode(type, text, line);
}
