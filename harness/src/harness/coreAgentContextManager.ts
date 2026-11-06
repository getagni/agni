/* Copyright (c) 2026 Agni. Licensed under the GNU Affero General Public License v3.0. */
import { ChatMessageRole, AgentMessage } from '../contracts.js';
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
	readonly messages: AgentMessage[];
	readonly restoredMissionCard: boolean;
	readonly estimatedTokens: number;
}

export type CoreAgentConversationSummarizer = (messages: AgentMessage[]) => Promise<string>;

export async function compactCoreAgentMessages(
	messages: AgentMessage[],
	mission: CoreAgentMissionController,
	countTokens: (text: string) => Promise<number>,
	threshold = CORE_AGENT_DEFAULT_INPUT_WINDOW_TOKENS,
	summarize?: CoreAgentConversationSummarizer,
): Promise<ICoreAgentCompactionResult> {
	const serialized = messages.map(messageToPlain).join('\n');
	const tokens = await countTokens(serialized);
	if (tokens < threshold * 0.9) {
		return { compacted: false, messages, restoredMissionCard: false, estimatedTokens: tokens };
	}
	const systemMessages = messages.filter(message => message.role === ChatMessageRole.System);
	const conversation = messages.filter(message => message.role !== ChatMessageRole.System);
	// Keep a recent window intact so the model retains the immediate tool-call/result sequence.
	const recent = conversation.slice(-8);
	const older = conversation.slice(0, -recent.length);
	if (!older.length) {
		return { compacted: false, messages, restoredMissionCard: false, estimatedTokens: tokens };
	}
	let summary: string;
	try {
		summary = summarize ? await summarize(older) : summarizeMessagesLocally(older);
	} catch {
		// Keep the original transcript if model-based summarization fails. Retrying on a later
		// iteration is preferable to silently losing context or resending a fake compacted prompt.
		return { compacted: false, messages, restoredMissionCard: false, estimatedTokens: tokens };
	}
	const summaryMessage: AgentMessage = {
		role: ChatMessageRole.User,
		content: [{ type: 'text', value: `Conversation summary (preserves earlier context):\n${summary}` }],
	};

	const missionCard: AgentMessage = {
		role: ChatMessageRole.User,
		content: [{ type: 'text', value: `Restored mission state after compaction:\n${mission.snapshotCard()}` }],
	};
	const compacted = [...systemMessages, summaryMessage, missionCard, ...recent];
	return { compacted: true, messages: compacted, restoredMissionCard: true, estimatedTokens: estimateCoreAgentTokens(compacted.map(messageToPlain).join('\n')) };
}

function summarizeMessagesLocally(messages: AgentMessage[]): string {
	// Unit callers without a model summarizer retain the full earlier content.
	return messages.map(message => `${message.role === ChatMessageRole.Assistant ? 'Assistant' : 'User'}: ${messageToPlain(message)}`).join('\n\n');
}

function messageToPlain(message: AgentMessage): string {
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
		if (part.type === 'image') {
			return '[Image attachment omitted from text summary; use the original image when available.]';
		}
		return '';
	}).join('\n');
}
