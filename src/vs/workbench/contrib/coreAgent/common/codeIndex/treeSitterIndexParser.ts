import type { Node, Parser } from '@vscode/tree-sitter-wasm';
import { Lazy } from '../../../../../base/common/lazy.js';
import { ITreeSitterLibraryService } from '../../../../../editor/common/services/treeSitter/treeSitterLibraryService.js';
import { IIndexSyntaxNode } from './indexSyntaxNode.js';

export class TreeSitterIndexParser {

	private readonly _parser: Lazy<Promise<Parser>>;

	constructor(
		@ITreeSitterLibraryService private readonly _treeSitterLibraryService: ITreeSitterLibraryService,
	) {
		this._parser = new Lazy(() => this._treeSitterLibraryService.getParserClass().then(ParserCtor => new ParserCtor()));
	}

	async parse(source: string, grammarId: string): Promise<IIndexSyntaxNode | undefined> {
		const language = await this._treeSitterLibraryService.getLanguagePromise(grammarId);
		if (!language) {
			return undefined;
		}
		const parser = await this._parser.value;
		parser.setLanguage(language);
		const tree = parser.parse(source);
		if (!tree) {
			return undefined;
		}
		return new TreeSitterIndexNode(tree.rootNode);
	}
}

class TreeSitterIndexNode implements IIndexSyntaxNode {
	constructor(private readonly _node: Node) { }

	get type(): string {
		return this._node.type;
	}

	get text(): string {
		return this._node.text;
	}

	get startLine(): number {
		return this._node.startPosition.row + 1;
	}

	get endLine(): number {
		const end = this._node.endPosition;
		if (end.column === 0 && end.row > this._node.startPosition.row) {
			return end.row;
		}
		return end.row + 1;
	}

	get isExtra(): boolean {
		return this._node.isExtra;
	}

	child(index: number): IIndexSyntaxNode | undefined {
		const child = this._node.child(index);
		return child ? new TreeSitterIndexNode(child) : undefined;
	}

	children(): readonly IIndexSyntaxNode[] {
		const result: IIndexSyntaxNode[] = [];
		for (const child of this._node.children) {
			if (child) {
				result.push(new TreeSitterIndexNode(child));
			}
		}
		return result;
	}

	field(name: string): readonly IIndexSyntaxNode[] {
		const result: IIndexSyntaxNode[] = [];
		for (const child of this._node.childrenForFieldName(name)) {
			if (child) {
				result.push(new TreeSitterIndexNode(child));
			}
		}
		return result;
	}

	prevSibling(): IIndexSyntaxNode | undefined {
		const prev = this._node.previousSibling;
		return prev ? new TreeSitterIndexNode(prev) : undefined;
	}

	parent(): IIndexSyntaxNode | undefined {
		const parent = this._node.parent;
		return parent ? new TreeSitterIndexNode(parent) : undefined;
	}
}
