/* Copyright (c) 2026 Agni. Licensed under the GNU Affero General Public License v3.0. */
import { AUTOPILOT_ASK_USER_RESPONSE } from '../contracts.js';

export type CoreAgentAskDecision = 'stop' | 'continue';

export function decideCoreAgentAskOutcome(resultText: string): CoreAgentAskDecision {
	const text = resultText.trim();
	if (!text || text === AUTOPILOT_ASK_USER_RESPONSE || /not available to respond/i.test(text)) {
		return 'continue';
	}

	try {
		const parsed = JSON.parse(text) as { answers?: Record<string, IAskAnswerBlob> };
		const answers = parsed.answers ?? (isAnswerMap(parsed) ? parsed : undefined);
		if (answers) {
			for (const value of Object.values(answers)) {
				if (!value || typeof value !== 'object' || value.skipped) {
					continue;
				}
				const bits = [...(value.selected ?? []), value.freeText ?? ''];
				if (bits.some(bit => isStopLabel(String(bit)))) {
					return 'stop';
				}
			}
			return 'continue';
		}
	} catch {
		// Not JSON — fall through to raw text.
	}

	return isStopLabel(text) ? 'stop' : 'continue';
}

interface IAskAnswerBlob {
	readonly selected?: readonly string[];
	readonly freeText?: string | null;
	readonly skipped?: boolean;
}

function isAnswerMap(value: unknown): value is Record<string, IAskAnswerBlob> {
	return !!value && typeof value === 'object' && !Array.isArray(value) && !('answers' in value);
}

function isStopLabel(value: string): boolean {
	return /\bstop here\b/i.test(value) || /^\s*stop\s*$/i.test(value);
}
