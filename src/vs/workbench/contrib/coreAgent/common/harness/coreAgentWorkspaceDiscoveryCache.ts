import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { URI } from '../../../../../base/common/uri.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { IWorkspaceFolder } from '../../../../../platform/workspace/common/workspace.js';
import { formatWorkspaceAgentsMdSection, IWorkspaceAgentsMdEntry, loadWorkspaceAgentsMd } from './coreAgentAgentsMd.js';
import { formatWorkspaceSkillsIndexSection, IWorkspaceSkillIndexEntry, loadWorkspaceSkills } from './coreAgentWorkspaceSkills.js';

interface ICachedAgents {
	readonly version: string;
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

	invalidateUri(uri: URI): void {
		const path = uri.path.toLowerCase();
		if (path.endsWith('/agents.md') || path.endsWith('agents.md')) {
			this._agents = undefined;
		}
		if (path.includes('/skills/') || path.endsWith('/skill.md')) {
			this._skills = undefined;
		}
	}

	async loadAgents(
		fileService: IFileService,
		folders: readonly IWorkspaceFolder[],
		logService: ILogService,
		token: CancellationToken,
	): Promise<IWorkspaceAgentsMdEntry[]> {
		const version = await this._folderVersion(fileService, folders, 'AGENTS.md');
		if (this._agents && this._agents.version === version) {
			return this._agents.entries;
		}
		const entries = await loadWorkspaceAgentsMd(fileService, folders, logService, token);
		this._agents = { version, entries };
		return entries;
	}

	async loadSkills(
		fileService: IFileService,
		folders: readonly IWorkspaceFolder[],
		logService: ILogService,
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
		fileService: IFileService,
		folders: readonly IWorkspaceFolder[],
		logService: ILogService,
		token: CancellationToken,
	): Promise<{ agentsMdSection?: string; skillsIndexSection?: string }> {
		const [agents, skills] = await Promise.all([
			this.loadAgents(fileService, folders, logService, token),
			this.loadSkills(fileService, folders, logService, token),
		]);
		return {
			agentsMdSection: formatWorkspaceAgentsMdSection(agents),
			skillsIndexSection: formatWorkspaceSkillsIndexSection(skills),
		};
	}

	private async _folderVersion(
		fileService: IFileService,
		folders: readonly IWorkspaceFolder[],
		relativePath: string,
	): Promise<string> {
		const parts = await Promise.all(folders.map(async folder => {
			const uri = URI.joinPath(folder.uri, relativePath);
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
