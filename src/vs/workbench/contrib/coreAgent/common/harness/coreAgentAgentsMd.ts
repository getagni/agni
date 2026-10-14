import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { isCancellationError } from '../../../../../base/common/errors.js';
import { relativePath } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { FileOperationError, FileOperationResult, IFileService } from '../../../../../platform/files/common/files.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { IWorkspaceFolder } from '../../../../../platform/workspace/common/workspace.js';
import { AGENT_MD_FILENAME } from '../../../chat/common/promptSyntax/config/promptFileNames.js';
import {
	CORE_AGENT_AGENTS_MD_INCLUDE_MAX_BYTES,
	CORE_AGENT_AGENTS_MD_INCLUDES_MAX_TOTAL_BYTES,
	CORE_AGENT_AGENTS_MD_MAX_INCLUDES,
} from '../coreAgentConstants.js';

const INSTRUCTION_EXT = /\.(?:md|markdown|txt)$/i;
const SCHEME_RE = /^[a-z][a-z0-9+.-]*:/i;
const REFERENTIAL_RE = /\b(?:see|read|follow|open|include)\b[\s\S]{0,80}?([^\s`"'<>()]+?\.(?:md|markdown|txt))\b/gi;

export interface IWorkspaceAgentsMdInclude {
	readonly relativePath: string;
	readonly content: string;
	readonly truncated: boolean;
}

export interface IWorkspaceAgentsMdEntry {
	readonly folderName: string;
	readonly content: string;
	readonly includes?: readonly IWorkspaceAgentsMdInclude[];
}

export function extractAgentsMdIncludeHrefs(markdown: string): string[] {
	const text = markdown.replace(/```[\s\S]*?```/g, '');
	const found: string[] = [];
	const seen = new Set<string>();
	const add = (raw: string | undefined) => {
		const href = normalizeIncludeHref(raw);
		if (!href || seen.has(href)) {
			return;
		}
		seen.add(href);
		found.push(href);
	};
	for (const match of text.matchAll(/\[[^\]]*\]\(([^)]+)\)/g)) {
		add(match[1]);
	}
	for (const match of text.matchAll(/`([^`]+)`/g)) {
		add(match[1]);
	}
	REFERENTIAL_RE.lastIndex = 0;
	for (const match of text.matchAll(REFERENTIAL_RE)) {
		add(match[1]);
	}
	return found.slice(0, CORE_AGENT_AGENTS_MD_MAX_INCLUDES);
}

export function resolveAgentsMdIncludeUri(folderUri: URI, href: string): URI | undefined {
	const normalized = normalizeIncludeHref(href);
	if (!normalized) {
		return undefined;
	}
	const target = URI.joinPath(folderUri, normalized);
	const rel = relativePath(folderUri, target);
	if (!rel || rel === '.' || rel.startsWith('..') || rel.split(/[\\/]/).includes('..')) {
		return undefined;
	}
	return target;
}

export async function loadWorkspaceAgentsMd(
	fileService: Pick<IFileService, 'readFile' | 'stat' | 'resolve'>,
	folders: readonly IWorkspaceFolder[],
	logService: Pick<ILogService, 'warn'>,
	token: CancellationToken,
): Promise<IWorkspaceAgentsMdEntry[]> {
	const entries = await Promise.all(folders.map(async (workspaceFolder): Promise<IWorkspaceAgentsMdEntry | undefined> => {
		if (token.isCancellationRequested) {
			return undefined;
		}
		const uri = URI.joinPath(workspaceFolder.uri, AGENT_MD_FILENAME);
		try {
			const file = await fileService.readFile(uri, undefined, token);
			const content = file.value.toString().trim();
			if (!content) {
				return undefined;
			}
			const includes = await loadAgentsMdIncludes(fileService, workspaceFolder.uri, content, logService, token);
			return includes.length
				? { folderName: workspaceFolder.name, content, includes }
				: { folderName: workspaceFolder.name, content };
		} catch (err) {
			if (err instanceof FileOperationError && err.fileOperationResult === FileOperationResult.FILE_NOT_FOUND) {
				return undefined;
			}
			if (isCancellationError(err)) {
				return undefined;
			}
			logService.warn(`[CoreAgent] Failed to read ${uri.toString()}`, err);
			return undefined;
		}
	}));
	return entries.filter((entry): entry is IWorkspaceAgentsMdEntry => !!entry);
}

export function formatWorkspaceAgentsMdSection(entries: readonly IWorkspaceAgentsMdEntry[]): string | undefined {
	if (entries.length === 0) {
		return undefined;
	}
	const blocks = entries.map(entry => {
		const parts = [`## ${entry.folderName}\n${entry.content}`];
		for (const include of entry.includes ?? []) {
			parts.push(`### Included from AGENTS.md: ${include.relativePath}\n${include.content}`);
		}
		return parts.join('\n\n');
	});
	return ['# Workspace agent instructions (AGENTS.md)', ...blocks].join('\n\n');
}

export async function agentsMdIncludeStatsVersion(
	fileService: Pick<IFileService, 'readFile' | 'stat' | 'resolve'>,
	folders: readonly IWorkspaceFolder[],
	entries: readonly IWorkspaceAgentsMdEntry[],
): Promise<string> {
	const parts: string[] = [];
	for (const entry of entries) {
		const folder = folders.find(candidate => candidate.name === entry.folderName);
		if (!folder) {
			continue;
		}
		for (const include of entry.includes ?? []) {
			const uri = resolveAgentsMdIncludeUri(folder.uri, include.relativePath);
			if (!uri) {
				parts.push(`${include.relativePath}:rejected`);
				continue;
			}
			try {
				const stat = await fileService.stat(uri);
				parts.push(`${uri.toString()}:${stat.mtime ?? 0}:${stat.size ?? 0}`);
			} catch {
				parts.push(`${uri.toString()}:missing`);
			}
		}
	}
	return parts.join('|') || 'no-includes';
}

function normalizeIncludeHref(raw: string | undefined): string | undefined {
	if (!raw) {
		return undefined;
	}
	let href = raw.trim().replace(/\\/g, '/');
	href = href.split('#')[0]?.split('?')[0]?.trim() ?? '';
	if (!href || SCHEME_RE.test(href) || href.startsWith('/') || href === AGENT_MD_FILENAME || href === `./${AGENT_MD_FILENAME}`) {
		return undefined;
	}
	if (!INSTRUCTION_EXT.test(href)) {
		return undefined;
	}
	return href;
}

async function loadAgentsMdIncludes(
	fileService: Pick<IFileService, 'readFile' | 'stat' | 'resolve'>,
	folderUri: URI,
	agentsMdContent: string,
	logService: Pick<ILogService, 'warn'>,
	token: CancellationToken,
): Promise<IWorkspaceAgentsMdInclude[]> {
	const includes: IWorkspaceAgentsMdInclude[] = [];
	let totalBytes = 0;
	for (const href of extractAgentsMdIncludeHrefs(agentsMdContent)) {
		if (token.isCancellationRequested || includes.length >= CORE_AGENT_AGENTS_MD_MAX_INCLUDES) {
			break;
		}
		if (totalBytes >= CORE_AGENT_AGENTS_MD_INCLUDES_MAX_TOTAL_BYTES) {
			break;
		}
		const uri = resolveAgentsMdIncludeUri(folderUri, href);
		if (!uri) {
			continue;
		}
		try {
			const file = await fileService.readFile(uri, undefined, token);
			if (!file.value.byteLength) {
				continue;
			}
			const remainingTotal = CORE_AGENT_AGENTS_MD_INCLUDES_MAX_TOTAL_BYTES - totalBytes;
			const cap = Math.min(CORE_AGENT_AGENTS_MD_INCLUDE_MAX_BYTES, remainingTotal);
			if (cap <= 0) {
				break;
			}
			let truncated = false;
			let content: string;
			if (file.value.byteLength > cap) {
				content = file.value.slice(0, cap).toString() + '\n\n[truncated]';
				truncated = true;
			} else {
				content = file.value.toString();
			}
			const trimmed = content.trim();
			if (!trimmed) {
				continue;
			}
			includes.push({ relativePath: href, content: trimmed, truncated });
			totalBytes += file.value.byteLength > cap ? cap : file.value.byteLength;
		} catch (err) {
			if (err instanceof FileOperationError && err.fileOperationResult === FileOperationResult.FILE_NOT_FOUND) {
				continue;
			}
			if (isCancellationError(err)) {
				return includes;
			}
			logService.warn(`[CoreAgent] Failed to read AGENTS.md include ${uri.toString()}`, err);
		}
	}
	return includes;
}
