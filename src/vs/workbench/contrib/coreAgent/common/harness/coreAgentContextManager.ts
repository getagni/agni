import { ChatMessageRole } from '../../../chat/common/languageModelRoles.js';
import type { IChatMessage } from '../../../chat/common/languageModels.js';
import { CORE_AGENT_DEFAULT_INPUT_WINDOW_TOKENS } from '../coreAgentConstants.js';
import { CoreAgentMissionController } from './coreAgentMissionController.js';

export interface ICoreAgentArtifact {
	readonly id: string;
	readonly summary: string;
	readonly content: string;
}

export class CoreAgentArtifactStore {
	private readonly _artifacts = new Map<string, ICoreAgentArtifact>();
	private _seq = 0;

	store(summary: string, content: string): ICoreAgentArtifact {
		this._seq++;
		const id = `artifact_${this._seq}`;
		const artifact = { id, summary, content };
		this._artifacts.set(id, artifact);
		return artifact;
	}

	get(id: string): ICoreAgentArtifact | undefined {
		return this._artifacts.get(id);
	}

	referenceText(artifact: ICoreAgentArtifact): string {
		return `status: truncated\nsummary: ${artifact.summary}\nartifact: ${artifact.id}\nnext: Ask to retrieve artifact ${artifact.id} only if the omitted details are required.`;
	}
}

export function estimateCoreAgentTokens(text: string): number {
	return Math.ceil(text.length / 4);
}

export function maybeStoreOversizedOutput(store: CoreAgentArtifactStore, preview: string, maxChars = 8_000): { text: string; artifactId?: string } {
	if (preview.length <= maxChars) {
		return { text: preview };
	}
	const artifact = store.store(preview.slice(0, 180), preview);
	return { text: store.referenceText(artifact), artifactId: artifact.id };
}

export interface ICoreAgentCompactionResult {
	readonly compacted: boolean;
	readonly messages: IChatMessage[];
	readonly restoredMissionCard: boolean;
}

export async function compactCoreAgentMessages(
	messages: IChatMessage[],
	mission: CoreAgentMissionController,
	countTokens: (text: string) => Promise<number>,
	threshold = CORE_AGENT_DEFAULT_INPUT_WINDOW_TOKENS,
): Promise<ICoreAgentCompactionResult> {
	const serialized = messages.map(messageToPlain).join('\n');
	const tokens = await countTokens(serialized);
	if (tokens < threshold * 0.85) {
		return { compacted: false, messages, restoredMissionCard: false };
	}

	const kept: IChatMessage[] = [];
	const toolResultIndexes: number[] = [];
	for (let i = 0; i < messages.length; i++) {
		const message = messages[i]!;
		if (message.role === ChatMessageRole.System) {
			kept.push(message);
			continue;
		}
		const isTool = message.content.some(part => part.type === 'tool_result');
		if (isTool) {
			toolResultIndexes.push(i);
		}
		kept.push(message);
	}

	const staleCutoff = Math.max(0, toolResultIndexes.length - 4);
	for (let i = 0; i < staleCutoff; i++) {
		const index = toolResultIndexes[i]!;
		const message = kept[index];
		if (!message) {
			continue;
		}
		kept[index] = {
			role: ChatMessageRole.User,
			content: message.content.map(part => {
				if (part.type !== 'tool_result') {
					return part;
				}
				return {
					...part,
					value: [{ type: 'text' as const, value: 'Compacted stale tool output. Full details omitted; use remaining recent results and mission state.' }],
				};
			}),
		};
	}

	const missionCard: IChatMessage = {
		role: ChatMessageRole.User,
		content: [{ type: 'text', value: `Restored mission state after compaction:\n${mission.snapshotCard()}` }],
	};
	const system = kept[0];
	const rest = kept.slice(1);
	const compacted = system ? [system, missionCard, ...rest] : [missionCard, ...rest];
	return { compacted: true, messages: compacted, restoredMissionCard: true };
}

function messageToPlain(message: IChatMessage): string {
	return message.content.map(part => {
		if (part.type === 'text') {
			return part.value;
		}
		if (part.type === 'tool_use') {
			return `${part.name}(${JSON.stringify(part.parameters)})`;
		}
		if (part.type === 'tool_result') {
			return part.value.map(value => value.type === 'text' ? value.value : '').join('\n');
		}
		return '';
	}).join('\n');
}
