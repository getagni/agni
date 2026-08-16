export interface IWorkspaceAgentsMdEntry {
	readonly folderName: string;
	readonly content: string;
}

export function formatWorkspaceAgentsMdSection(entries: readonly IWorkspaceAgentsMdEntry[]): string | undefined {
	if (entries.length === 0) {
		return undefined;
	}
	const blocks = entries.map(entry => `## ${entry.folderName}\n${entry.content}`);
	return ['# Workspace agent instructions (AGENTS.md)', ...blocks].join('\n\n');
}
