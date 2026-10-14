import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { isCancellationError } from '../../../../../base/common/errors.js';
import { relativePath } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { parseFrontMatter } from '../../../../../base/common/yaml.js';
import { FileOperationError, FileOperationResult, IFileService } from '../../../../../platform/files/common/files.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { IWorkspaceFolder } from '../../../../../platform/workspace/common/workspace.js';
import { SKILL_FILENAME } from '../../../chat/common/promptSyntax/config/promptFileNames.js';
import { CORE_AGENT_TOOL_OPENAI_NAMES } from '../coreAgentConstants.js';
import { isUserFacingRequest } from './coreAgentMissionController.js';

/** Workspace-relative folders that follow the Agent Skills layout (`<folder>/<name>/SKILL.md`). */
export const CORE_AGENT_WORKSPACE_SKILL_SOURCE_FOLDERS = [
	'.agents/skills',
	'.github/skills',
	'.claude/skills',
] as const;

export const SKILL_INDEX_DESCRIPTION_MAX_CHARS = 200;

export interface IWorkspaceSkillIndexEntry {
	readonly name: string;
	readonly description: string;
	readonly filePath: string;
}

const SKILL_STOPWORDS = new Set(['this', 'that', 'with', 'from', 'your', 'have', 'will', 'when', 'into', 'using', 'used', 'file', 'files', 'skill', 'workspace']);

export function matchingWorkspaceSkills(objective: string, skills: readonly IWorkspaceSkillIndexEntry[]): IWorkspaceSkillIndexEntry[] {
	const userFacing = isUserFacingRequest(objective);
	const objectiveTokens = significantTokens(objective);
	return skills.filter(skill => {
		const blob = `${skill.name} ${skill.description}`;
		if (userFacing && /\b(launch|playwright|screenshot)\b/i.test(blob)) {
			return true;
		}
		let overlap = 0;
		for (const token of significantTokens(blob)) {
			if (objectiveTokens.has(token)) {
				overlap++;
			}
		}
		return overlap >= 2;
	});
}

function significantTokens(text: string): Set<string> {
	const tokens = new Set<string>();
	for (const match of text.toLowerCase().matchAll(/\b[a-z][a-z0-9]{3,}\b/g)) {
		if (!SKILL_STOPWORDS.has(match[0])) {
			tokens.add(match[0]);
		}
	}
	return tokens;
}

export function parseSkillIndexMetadata(content: string, folderName: string): { name: string; description: string } {
	const parsed = parseFrontMatter(content);
	const name = parsed?.getStringValue('name')?.trim() || folderName;
	const raw = (parsed?.getStringValue('description') ?? '').replace(/\s+/g, ' ').trim();
	const description = raw.length <= SKILL_INDEX_DESCRIPTION_MAX_CHARS
		? raw
		: `${raw.slice(0, SKILL_INDEX_DESCRIPTION_MAX_CHARS - 1).trimEnd()}…`;
	return { name, description };
}

export function formatWorkspaceSkillsIndexSection(entries: readonly IWorkspaceSkillIndexEntry[]): string | undefined {
	if (entries.length === 0) {
		return undefined;
	}
	const { readFile } = CORE_AGENT_TOOL_OPENAI_NAMES;
	const lines = [
		'# Workspace skills (index)',
		`When a skill matches the task, read its file with ${readFile} and follow it before acting.`,
		'',
	];
	for (const entry of entries) {
		if (entry.description) {
			lines.push(`- ${entry.name}: ${entry.description} — \`${entry.filePath}\``);
		} else {
			lines.push(`- ${entry.name} — \`${entry.filePath}\``);
		}
	}
	return lines.join('\n');
}

export async function loadWorkspaceSkills(
	fileService: Pick<IFileService, 'readFile' | 'stat' | 'resolve'>,
	folders: readonly IWorkspaceFolder[],
	logService: Pick<ILogService, 'warn'>,
	token: CancellationToken,
): Promise<IWorkspaceSkillIndexEntry[]> {
	const seen = new Set<string>();
	const entries: IWorkspaceSkillIndexEntry[] = [];
	for (const workspaceFolder of folders) {
		if (token.isCancellationRequested) {
			break;
		}
		for (const source of CORE_AGENT_WORKSPACE_SKILL_SOURCE_FOLDERS) {
			const found = await loadSkillsFromSourceFolder(fileService, workspaceFolder, source, logService, token);
			for (const entry of found) {
				const key = entry.name.toLowerCase();
				if (seen.has(key)) {
					continue;
				}
				seen.add(key);
				entries.push(entry);
			}
		}
	}
	return entries;
}

async function loadSkillsFromSourceFolder(
	fileService: Pick<IFileService, 'readFile' | 'stat' | 'resolve'>,
	workspaceFolder: IWorkspaceFolder,
	source: string,
	logService: Pick<ILogService, 'warn'>,
	token: CancellationToken,
): Promise<IWorkspaceSkillIndexEntry[]> {
	const sourceUri = URI.joinPath(workspaceFolder.uri, source);
	let children;
	try {
		const stat = await fileService.resolve(sourceUri);
		if (!stat.isDirectory || !stat.children) {
			return [];
		}
		children = stat.children;
	} catch (err) {
		if (err instanceof FileOperationError && err.fileOperationResult === FileOperationResult.FILE_NOT_FOUND) {
			return [];
		}
		if (isCancellationError(err)) {
			return [];
		}
		logService.warn(`[CoreAgent] Failed to list ${sourceUri.toString()}`, err);
		return [];
	}

	const entries: IWorkspaceSkillIndexEntry[] = [];
	for (const child of children) {
		if (token.isCancellationRequested) {
			break;
		}
		if (!child.isDirectory) {
			continue;
		}
		const skillUri = URI.joinPath(child.resource, SKILL_FILENAME);
		try {
			const file = await fileService.readFile(skillUri, undefined, token);
			const content = file.value.toString().trim();
			if (!content) {
				continue;
			}
			const folderName = child.name || child.resource.path.split('/').pop() || 'skill';
			const { name, description } = parseSkillIndexMetadata(content, folderName);
			const rel = relativePath(workspaceFolder.uri, skillUri);
			const filePath = (rel ?? skillUri.fsPath).replace(/\\/g, '/');
			entries.push({ name, description, filePath });
		} catch (err) {
			if (err instanceof FileOperationError && err.fileOperationResult === FileOperationResult.FILE_NOT_FOUND) {
				continue;
			}
			if (isCancellationError(err)) {
				return entries;
			}
			logService.warn(`[CoreAgent] Failed to read ${skillUri.toString()}`, err);
		}
	}
	return entries;
}
