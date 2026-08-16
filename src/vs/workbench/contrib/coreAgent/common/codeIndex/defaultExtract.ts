import { IndexEntry } from './indexEntries.js';
import { collectPrecedingAttrs, detectModuleDoc, docCommentStartLine, ICodeIndexLanguage } from './codeIndexLanguage.js';
import { IIndexSyntaxNode } from './indexSyntaxNode.js';
import { formatSkeleton } from './skeletonFormatter.js';

export function defaultExtract(language: ICodeIndexLanguage, root: IIndexSyntaxNode): string {
	const entries: IndexEntry[] = [];
	const testLines: number[] = [];
	const isDoc = language.isDocComment;
	const isAttr = language.isAttr;
	const isTest = language.isTestNode;

	for (const child of root.children()) {
		if ((isAttr && isAttr(child)) || (isDoc && isDoc(child))) {
			continue;
		}
		const attrs = collectPrecedingAttrs(child, isAttr);
		if (isTest && isTest(child, attrs)) {
			testLines.push(child.startLine);
			continue;
		}
		const extracted = language.extractNodes(child, attrs);
		for (let i = 0; i < extracted.length; i++) {
			const entry = extracted[i]!;
			if (i === 0 && isDoc && entry.kind === 'item') {
				const docStart = docCommentStartLine(child, isDoc, isAttr);
				if (docStart !== undefined && docStart < entry.lineStart) {
					entry.lineStart = docStart;
				}
			}
			entries.push(entry);
		}
	}

	const moduleDoc = detectModuleDoc(root, language.isModuleDoc, isAttr);
	return formatSkeleton(entries, {
		testLines,
		moduleDoc,
		importSeparator: language.importSeparator,
	});
}
