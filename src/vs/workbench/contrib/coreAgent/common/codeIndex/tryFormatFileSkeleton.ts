import { CORE_AGENT_INDEX_FILE_MAX_BYTES } from '../coreAgentConstants.js';
import { grammarIdForFile, indexParsedTree, languageFromFilePath } from './codeIndex.js';
import { IIndexSyntaxNode } from './indexSyntaxNode.js';

export interface IFileSkeletonParser {
	parse(source: string, grammarId: string): Promise<IIndexSyntaxNode | undefined>;
}

export async function tryFormatFileSkeleton(options: {
	readonly filePath: string;
	readonly text: string;
	readonly size: number;
	readonly parser: IFileSkeletonParser;
}): Promise<string | undefined> {
	if (options.size > CORE_AGENT_INDEX_FILE_MAX_BYTES) {
		return undefined;
	}
	const language = languageFromFilePath(options.filePath);
	if (!language) {
		return undefined;
	}
	const root = await options.parser.parse(options.text, grammarIdForFile(options.filePath, language));
	if (!root) {
		return undefined;
	}
	const skeleton = indexParsedTree(root, language).replace(/\n+$/, '');
	return skeleton || undefined;
}
