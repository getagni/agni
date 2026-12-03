/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Agni. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0. See LICENSE.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/


export const CUSTOM_LLM_DEBUG_ENV = 'CUSTOM_LLM_DEBUG';

/** Default model id when the endpoint does not require a specific deployment name. */
export const CORE_AGENT_DEFAULT_MODEL_ID = 'z-ai/glm-5.3';
/** OpenRouter vision model used to turn attached images into text before the chat model sees the turn. */
export const CORE_AGENT_IMAGE_MODEL_ID = 'qwen/qwen3-vl-8b-instruct';

const OPENROUTER_ROUTING_SUFFIX_PATTERN = /:(floor|nitro|free)$/i;

/** Strip OpenRouter routing suffixes from a model slug. */
export function stripOpenRouterRoutingSuffix(modelId: string): string {
	return modelId.replace(OPENROUTER_ROUTING_SUFFIX_PATTERN, '');
}

/** Normalize a model slug for outbound API calls (strip persisted routing suffixes). */
export function resolveCoreAgentApiModelId(modelId: string, _profileId: string): string {
	return stripOpenRouterRoutingSuffix(modelId);
}



export function hasCustomLlmCredentials(): boolean {
	const { url, token } = readAgniModelEnv();
	return !!(url && token);
}



/** Log verbose Core Agent / custom LLM HTTP + SSE diagnostics when CUSTOM_LLM_DEBUG=1. */
export function isCustomLlmDebugEnabled(): boolean {
	return readEnvFlag(CUSTOM_LLM_DEBUG_ENV);
}

export function readAgniModelEnv(source: NodeJS.ProcessEnv = process.env): { url: string | undefined; token: string | undefined } {
	const url = source.AGNI_LLM_URL?.trim();
	const token = source.AGNI_LLM_KEY?.trim();
	if (url || token) { return { url, token }; }
	return { url: source.CUSTOM_LLM_URL?.trim(), token: source.CUSTOM_LLM_TOKEN?.trim() };
}

/** Only send credentials over HTTPS, with HTTP available for local development. */
export function validateCoreAgentEndpoint(value: string): URL {
	const endpoint = new URL(value);
	const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(endpoint.hostname);
	if ((endpoint.protocol !== 'https:' && !(endpoint.protocol === 'http:' && loopback)) || endpoint.username || endpoint.password || endpoint.hash) {
		throw new Error('Use an HTTPS endpoint or an HTTP loopback address for local development. Keep credentials out of the URL.');
	}
	return endpoint;
}
function readEnvFlag(name: string): boolean { return /^(1|true|yes)$/i.test(process.env[name]?.trim() || ''); }
