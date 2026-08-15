import { posix } from '../../../../../base/common/path.js';
import { defaultExtract } from './defaultExtract.js';
import { ICodeIndexLanguage } from './codeIndexLanguage.js';
import { IIndexSyntaxNode } from './indexSyntaxNode.js';
import { pythonIndexLanguage } from './languages/python.js';
import { rustIndexLanguage } from './languages/rust.js';
import { typescriptIndexLanguage } from './languages/typescript.js';

export type CodeIndexLanguageName = 'typescript' | 'python' | 'rust';

const EXT_TO_LANGUAGE: Record<string, CodeIndexLanguageName> = {
	ts: 'typescript',
	mts: 'typescript',
	cts: 'typescript',
	tsx: 'typescript',
	js: 'typescript',
	jsx: 'typescript',
	mjs: 'typescript',
	cjs: 'typescript',
	py: 'python',
	pyi: 'python',
	rs: 'rust',
};

const LANGUAGES: Record<CodeIndexLanguageName, ICodeIndexLanguage> = {
	typescript: typescriptIndexLanguage,
	python: pythonIndexLanguage,
	rust: rustIndexLanguage,
};

export function languageFromFilePath(filePath: string): CodeIndexLanguageName | undefined {
	const base = posix.basename(filePath.replace(/\\/g, '/'));
	const dot = base.lastIndexOf('.');
	if (dot <= 0 || dot === base.length - 1) {
		return undefined;
	}
	return EXT_TO_LANGUAGE[base.slice(dot + 1).toLowerCase()];
}

export function grammarIdForFile(filePath: string, language: CodeIndexLanguageName): string {
	const lower = filePath.replace(/\\/g, '/').toLowerCase();
	if (lower.endsWith('.tsx')) {
		return 'tsx';
	}
	if (language === 'typescript') {
		return 'typescript';
	}
	return language;
}

export function indexParsedTree(root: IIndexSyntaxNode, language: CodeIndexLanguageName): string {
	return defaultExtract(LANGUAGES[language], root);
}
