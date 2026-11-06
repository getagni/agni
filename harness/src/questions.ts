/* Copyright (c) 2026 Agni. Licensed under the GNU Affero General Public License v3.0. */
import { normalizeToolParameters } from './tools/coreAgentToolUtils.js';

export interface AgentQuestion {
	question: string;
	choices: { label: string; description?: string }[];
	multiSelect: boolean;
	allowFreeformInput: boolean;
}

export function parseQuestions(value: unknown): AgentQuestion[] {
	if (!Array.isArray(value) || !value.length) { throw new Error('questions must be a nonempty array.'); }
	return value.map(raw => {
		const item = normalizeToolParameters(raw);
		if (typeof item.question !== 'string' || !item.question.trim()) { throw new Error('Each question requires question text.'); }
		const options = item.choices ?? item.options ?? [];
		if (!Array.isArray(options)) { throw new Error('Question choices must be an array.'); }
		const choices = options.map(rawChoice => {
			const choice = normalizeToolParameters(rawChoice);
			if (typeof choice.label !== 'string' || !choice.label.trim()) { throw new Error('Each choice requires a label.'); }
			return { label: choice.label, description: typeof choice.description === 'string' ? choice.description : undefined };
		});
		return { question: item.question, choices, multiSelect: item.multiSelect === true, allowFreeformInput: !choices.length || item.allowFreeformInput !== false };
	});
}
