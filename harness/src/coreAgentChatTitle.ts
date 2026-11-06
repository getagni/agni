/* Copyright (c) 2026 Agni. Licensed under the GNU Affero General Public License v3.0. */
import { CancellationToken, HistoryEntry } from './contracts.js';
import {
	OpenAiChatMessage,
} from './openAiChatCompletions.js';

export const CORE_AGENT_TITLE_MODEL_ID = 'openai/gpt-4o';
export const CORE_AGENT_TITLE_MAX_LENGTH = 80;

const TITLE_SYSTEM_PROMPT = [
	'You are an expert in crafting ultra-compact titles for chatbot conversations. You are presented with a chat request, and you reply with only a brief title that captures the main topic of that request.',
	'Write the title in sentence case, not title case. Preserve product names, abbreviations, code symbols, and proper nouns.',
	'Aim for 3-6 words. Prefer the shortest accurate title.',
	'Drop articles like "a", "an", and "the" unless needed for clarity.',
	'Drop filler and generic framing like "help with", "question about", "request for", or "issue with".',
	'Prefer short, concrete synonyms and omit unnecessary words.',
	'Do not wrap the title in quotes or add trailing punctuation.',
	'Here are some examples of good titles:',
	'- Git rebase question',
	'- Install Python packages',
	'- LinkedList implementation location',
	'- Add VS Code tree view',
	'- React useState usage',
].join('\n');

export function extractFirstUserPrompt(history: HistoryEntry[]): string | undefined {
	const message = history[0]?.request.message.trim();
	return message || undefined;
}

export function normalizeChatTitle(raw: string): string | undefined {
	let title = raw.trim().replace(/\s+/g, ' ');
	if ((title.startsWith('"') && title.endsWith('"')) || (title.startsWith('\'') && title.endsWith('\''))) {
		title = title.slice(1, -1).trim();
	}
	title = title.replace(/[.!?]+$/u, '').trim();
	if (!title || /can't assist with that/i.test(title)) {
		return undefined;
	}
	return title.slice(0, CORE_AGENT_TITLE_MAX_LENGTH);
}

export function buildChatTitleMessages(userPrompt: string): OpenAiChatMessage[] {
	return [
		{ role: 'system', content: TITLE_SYSTEM_PROMPT },
		{ role: 'user', content: `Please write a brief title for the following request:\n\n${userPrompt}` },
	];
}

export async function generateCoreAgentChatTitle(
	history: HistoryEntry[],
	complete: (messages: OpenAiChatMessage[], token: CancellationToken) => Promise<string>,
	token: CancellationToken,
): Promise<string | undefined> {
	const userPrompt = extractFirstUserPrompt(history);
	if (!userPrompt || token.isCancellationRequested) {
		return undefined;
	}
	try {
		const raw = await complete(buildChatTitleMessages(userPrompt), token);
		if (token.isCancellationRequested) {
			return undefined;
		}
		return normalizeChatTitle(raw);
	} catch {
		return undefined;
	}
}
