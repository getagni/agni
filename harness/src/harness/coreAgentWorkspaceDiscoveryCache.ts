/* Copyright (c) 2026 Agni. Licensed under the GNU Affero General Public License v3.0. */
import { CancellationToken, Resource, FileSystem, Logger, WorkspaceFolder } from '../contracts.js';
import { formatWorkspaceAgentsMdSection, IWorkspaceAgentsMdEntry, agentsMdIncludeStatsVersion, loadWorkspaceAgentsMd } from './coreAgentAgentsMd.js';
import { formatWorkspaceSkillsIndexSection, IWorkspaceSkillIndexEntry, loadWorkspaceSkills } from './coreAgentWorkspaceSkills.js';

interface ICachedAgents {
	readonly agentsVersion: string;
	readonly includeVersion: string;
	readonly entries: IWorkspaceAgentsMdEntry[];
}

interface ICachedSkills {
	readonly version: string;
	readonly entries: IWorkspaceSkillIndexEntry[];
}

export class CoreAgentWorkspaceDiscoveryCache {

	private _agents: ICachedAgents | undefined;
	private _skills: ICachedSkills | undefined;

	invalidate(): void {
		this._agents = undefined;
		this._skills = undefined;
	}

	invalidateUri(uri: Resource): void {
		const path = uri.path.toLowerCase();
		if (path.endsWith('/agents.md') || path.endsWith('agents.md')) {
			this._agents = undefined;
		} else if (this._agents?.entries.some(entry =>
			entry.includes?.some(include => {
				const rel = include.relativePath.replace(/\\/g, '/').toLowerCase();
				return path.endsWith(`/${rel}`) || path.endsWith(rel);
			}))) {
			this._agents = undefined;
		}
		if (path.includes('/skills/') || path.endsWith('/skill.md')) {
			this._skills = undefined;
		}
	}

	async loadAgents(
		fileService: Pick<FileSystem, 'readFile' | 'stat' | 'resolve'>,
		folders: readonly WorkspaceFolder[],
		logService: Pick<Logger, 'warn'>,
		token: CancellationToken,
	): Promise<IWorkspaceAgentsMdEntry[]> {
		const agentsVersion = await this._folderVersion(fileService, folders, 'AGENTS.md');
		if (this._agents && this._agents.agentsVersion === agentsVersion) {
			const includeVersion = await agentsMdIncludeStatsVersion(fileService, folders, this._agents.entries);
			if (includeVersion === this._agents.includeVersion) {
				return this._agents.entries;
			}
		}
		const entries = await loadWorkspaceAgentsMd(fileService, folders, logService, token);
		const includeVersion = await agentsMdIncludeStatsVersion(fileService, folders, entries);
		this._agents = { agentsVersion, includeVersion, entries };
		return entries;
	}

	async loadSkills(
		fileService: Pick<FileSystem, 'readFile' | 'stat' | 'resolve'>,
		folders: readonly WorkspaceFolder[],
		logService: Pick<Logger, 'warn'>,
		token: CancellationToken,
	): Promise<IWorkspaceSkillIndexEntry[]> {
		const version = await this._folderVersion(fileService, folders, '.agents/skills');
		if (this._skills && this._skills.version === version) {
			return this._skills.entries;
		}
		const entries = await loadWorkspaceSkills(fileService, folders, logService, token);
		this._skills = { version, entries };
		return entries;
	}

	async loadSections(
		fileService: Pick<FileSystem, 'readFile' | 'stat' | 'resolve'>,
		folders: readonly WorkspaceFolder[],
		logService: Pick<Logger, 'warn'>,
		token: CancellationToken,
	): Promise<{ agentsMdSection?: string; skillsIndexSection?: string; skills: readonly IWorkspaceSkillIndexEntry[] }> {
		const [agents, skills] = await Promise.all([
			this.loadAgents(fileService, folders, logService, token),
			this.loadSkills(fileService, folders, logService, token),
		]);
		return {
			agentsMdSection: formatWorkspaceAgentsMdSection(agents),
			skillsIndexSection: formatWorkspaceSkillsIndexSection(skills),
			skills,
		};
	}

	private async _folderVersion(
		fileService: Pick<FileSystem, 'readFile' | 'stat' | 'resolve'>,
		folders: readonly WorkspaceFolder[],
		relativePath: string,
	): Promise<string> {
		const parts = await Promise.all(folders.map(async folder => {
			const uri = Resource.joinPath(folder.uri, relativePath);
			try {
				const stat = await fileService.stat(uri);
				return `${uri.toString()}:${stat.mtime ?? 0}:${stat.size ?? 0}`;
			} catch {
				return `${uri.toString()}:missing`;
			}
		}));
		return parts.join('|');
	}
}
