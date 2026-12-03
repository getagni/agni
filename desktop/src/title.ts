/* Copyright (c) 2026 Agni. Licensed under the GNU Affero General Public License v3.0. */
import { buildChatTitleMessages, CORE_AGENT_TITLE_MODEL_ID, normalizeChatTitle, authorizationHeader, buildChatCompletionsRequestBody, extractTextFromChatCompletionJson, readAgniModelEnv, resolveCoreAgentProviderProfile, resolveCoreAgentApiModelId, validateCoreAgentEndpoint } from '@core-agent/harness';
export async function requestTaskTitle(prompt: string): Promise<string | undefined> {
	const { url, token } = readAgniModelEnv();
	if (!url || !token) { return undefined; }
	const profile = resolveCoreAgentProviderProfile(CORE_AGENT_TITLE_MODEL_ID);
	const response = await fetch(validateCoreAgentEndpoint(url), {
		method: 'POST', headers: authorizationHeader(token), signal: AbortSignal.timeout(10000), redirect: 'error',
		body: buildChatCompletionsRequestBody(resolveCoreAgentApiModelId(CORE_AGENT_TITLE_MODEL_ID, profile.id), buildChatTitleMessages(prompt), false, undefined, profile),
	});
	if (!response.ok) { throw new Error(`Title generation failed with HTTP ${response.status}`); }
	return normalizeChatTitle(extractTextFromChatCompletionJson(await response.text()));
}
