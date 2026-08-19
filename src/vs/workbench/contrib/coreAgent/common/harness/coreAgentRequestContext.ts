import { URI } from '../../../../../base/common/uri.js';
import { ChatAgentLocation } from '../../../chat/common/constants.js';
import { IChatRequestVariableEntry } from '../../../chat/common/attachments/chatVariableEntries.js';
import { IChatAgentRequest } from '../../../chat/common/participants/chatAgents.js';
import { CoreAgentHarnessMode } from './coreAgentHarnessTypes.js';

export interface ICoreAgentSerializedRequestContext {
	readonly mode: CoreAgentHarnessMode;
	readonly workingDirectory?: string;
	readonly location?: string;
	readonly locationData?: string;
	readonly attached: readonly string[];
}

export function serializeCoreAgentRequestContext(
	request: IChatAgentRequest,
	mode: CoreAgentHarnessMode,
): ICoreAgentSerializedRequestContext {
	const attached = (request.variables?.variables ?? []).map(formatAttachedVariable).filter(Boolean);
	return {
		mode,
		workingDirectory: request.workingDirectory?.fsPath,
		location: formatLocation(request.location),
		locationData: formatLocationData(request.locationData),
		attached,
	};
}

export function formatCoreAgentRequestContextSection(context: ICoreAgentSerializedRequestContext): string | undefined {
	const lines = ['# Request context', `Mode: ${context.mode}`];
	if (context.workingDirectory) {
		lines.push(`Working directory: ${context.workingDirectory}`);
	}
	if (context.location) {
		lines.push(`Location: ${context.location}`);
	}
	if (context.locationData) {
		lines.push(`Location data: ${context.locationData}`);
	}
	if (context.attached.length) {
		lines.push('Attached context:');
		for (const item of context.attached) {
			lines.push(`- ${item}`);
		}
	}
	if (lines.length === 2 && !context.workingDirectory && !context.location && !context.locationData) {
		return undefined;
	}
	return lines.join('\n');
}

function formatLocation(location: ChatAgentLocation | unknown): string | undefined {
	if (typeof location === 'string' && location.trim()) {
		return location;
	}
	return undefined;
}

function formatLocationData(locationData: unknown): string | undefined {
	if (!locationData || typeof locationData !== 'object') {
		return undefined;
	}
	try {
		return JSON.stringify(locationData);
	} catch {
		return undefined;
	}
}

function formatAttachedVariable(entry: IChatRequestVariableEntry): string {
	const name = entry.name || entry.id;
	const uri = IChatRequestVariableEntry.toUri(entry);
	const kind = entry.kind;
	if (uri) {
		const range = formatRange(entry.value);
		return range ? `${kind}: ${name} (${uri.fsPath} ${range})` : `${kind}: ${name} (${uri.fsPath})`;
	}
	if (typeof entry.value === 'string' && entry.value.trim()) {
		const preview = entry.value.replace(/\s+/g, ' ').trim().slice(0, 180);
		return `${kind}: ${name} — ${preview}`;
	}
	return `${kind}: ${name}`;
}

function formatRange(value: unknown): string | undefined {
	if (!value || typeof value !== 'object') {
		return undefined;
	}
	const range = (value as { range?: { startLineNumber?: number; endLineNumber?: number } }).range;
	if (!range?.startLineNumber) {
		return undefined;
	}
	const end = range.endLineNumber ?? range.startLineNumber;
	return end === range.startLineNumber ? `L${range.startLineNumber}` : `L${range.startLineNumber}-${end}`;
}

export function uriFromPossiblyRevived(value: unknown): URI | undefined {
	if (URI.isUri(value)) {
		return value;
	}
	return undefined;
}
