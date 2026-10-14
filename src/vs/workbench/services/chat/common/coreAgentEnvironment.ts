/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { env } from '../../../../base/common/process.js';

export const CUSTOM_LLM_URL_ENV = 'CUSTOM_LLM_URL';
export const CUSTOM_LLM_TOKEN_ENV = 'CUSTOM_LLM_TOKEN';
export const CUSTOM_LLM_DEBUG_ENV = 'CUSTOM_LLM_DEBUG';

/** Default model id when the endpoint does not require a specific deployment name. */
export const CORE_AGENT_DEFAULT_MODEL_ID = 'z-ai/glm-5.2';

const OPENROUTER_ROUTING_SUFFIX_PATTERN = /:(floor|nitro|free)$/i;

/** Strip OpenRouter routing suffixes from a model slug. */
export function stripOpenRouterRoutingSuffix(modelId: string): string {
	return modelId.replace(OPENROUTER_ROUTING_SUFFIX_PATTERN, '');
}

/** Normalize a model slug for outbound API calls (strip persisted routing suffixes). */
export function resolveCoreAgentApiModelId(modelId: string, _profileId: string): string {
	return stripOpenRouterRoutingSuffix(modelId);
}

export function readCustomLlmEnv(): { url: string | undefined; token: string | undefined } {
	try {
		const live = (globalThis as { vscode?: { process?: { env?: NodeJS.ProcessEnv } } }).vscode?.process?.env;
		const liveUrl = live?.[CUSTOM_LLM_URL_ENV]?.trim();
		const liveToken = live?.[CUSTOM_LLM_TOKEN_ENV]?.trim();
		if (liveUrl && liveToken) {
			return { url: liveUrl, token: liveToken };
		}
	} catch {
		// fall through to snapshot
	}
	return {
		url: env[CUSTOM_LLM_URL_ENV]?.trim() || undefined,
		token: env[CUSTOM_LLM_TOKEN_ENV]?.trim() || undefined,
	};
}

export function hasCustomLlmCredentials(): boolean {
	const { url, token } = readCustomLlmEnv();
	return !!(url && token);
}

function readEnvFlag(name: string): boolean {
	try {
		const live = (globalThis as { vscode?: { process?: { env?: NodeJS.ProcessEnv } } }).vscode?.process?.env;
		const liveValue = live?.[name]?.trim().toLowerCase();
		if (liveValue) {
			return liveValue === '1' || liveValue === 'true' || liveValue === 'yes';
		}
	} catch {
		// fall through
	}
	const value = env[name]?.trim().toLowerCase();
	return value === '1' || value === 'true' || value === 'yes';
}

/** Log verbose Core Agent / custom LLM HTTP + SSE diagnostics when CUSTOM_LLM_DEBUG=1. */
export function isCustomLlmDebugEnabled(): boolean {
	return readEnvFlag(CUSTOM_LLM_DEBUG_ENV);
}
