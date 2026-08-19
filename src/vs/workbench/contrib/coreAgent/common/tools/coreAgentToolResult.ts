export type CoreAgentToolResultStatus = 'ok' | 'error' | 'truncated';

export interface ICoreAgentToolResultEnvelope {
	readonly status: CoreAgentToolResultStatus;
	readonly summary: string;
	readonly details?: string;
	readonly truncated?: boolean;
	readonly artifactId?: string;
	readonly retryable?: boolean;
	readonly suggestedAction?: string;
	readonly diagnostics?: readonly string[];
}

export function formatCoreAgentToolResult(envelope: ICoreAgentToolResultEnvelope): string {
	const lines = [
		`status: ${envelope.status}`,
		`summary: ${envelope.summary}`,
	];
	if (envelope.truncated) {
		lines.push('truncated: true');
	}
	if (envelope.artifactId) {
		lines.push(`artifact: ${envelope.artifactId}`);
	}
	if (envelope.retryable) {
		lines.push('retryable: true');
	}
	if (envelope.suggestedAction) {
		lines.push(`next: ${envelope.suggestedAction}`);
	}
	if (envelope.diagnostics?.length) {
		lines.push(`diagnostics: ${envelope.diagnostics.join('; ')}`);
	}
	if (envelope.details) {
		lines.push('', envelope.details);
	}
	return lines.join('\n');
}
