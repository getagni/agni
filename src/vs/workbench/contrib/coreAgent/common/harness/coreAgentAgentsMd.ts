import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { isCancellationError } from '../../../../../base/common/errors.js';
import { URI } from '../../../../../base/common/uri.js';
import { FileOperationError, FileOperationResult, IFileService } from '../../../../../platform/files/common/files.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { IWorkspaceFolder } from '../../../../../platform/workspace/common/workspace.js';
import { AGENT_MD_FILENAME } from '../../../chat/common/promptSyntax/config/promptFileLocations.js';

export interface IWorkspaceAgentsMdEntry {
	readonly folderName: string;
	readonly content: string;
}

export async function loadWorkspaceAgentsMd(
	fileService: IFileService,
	folders: readonly IWorkspaceFolder[],
	logService: ILogService,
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
			return { folderName: workspaceFolder.name, content };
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
	const blocks = entries.map(entry => `## ${entry.folderName}\n${entry.content}`);
	return ['# Workspace agent instructions (AGENTS.md)', ...blocks].join('\n\n');
}
