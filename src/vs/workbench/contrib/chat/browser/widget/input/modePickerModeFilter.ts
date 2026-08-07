/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { ChatModeKind } from '../../../common/constants.js';
import { ChatMode, IChatMode } from '../../../common/chatModes.js';

export function isModeAllowedByVisibleIds(
	mode: IChatMode,
	visibleModeIds: readonly string[] | undefined,
	currentModeId: string,
	defaultAgentId?: string,
): boolean {
	if (!visibleModeIds?.length) {
		return true;
	}

	if (mode.id === currentModeId) {
		return true;
	}

	const allowed = new Set(visibleModeIds.map(id => id.toLowerCase()));
	const modeId = mode.id.toLowerCase();
	const modeName = mode.name.get().toLowerCase();

	if (allowed.has(modeId) || allowed.has(modeName)) {
		return true;
	}

	if (!mode.isBuiltin) {
		const agents = mode.agents?.get();
		if (agents?.length && defaultAgentId && agents.includes(defaultAgentId)) {
			return allowed.has(modeName) || allowed.has(modeId);
		}
	}

	return false;
}

export function filterBuiltinModesForVisibleIds(
	modes: readonly IChatMode[],
	visibleModeIds: readonly string[] | undefined,
	currentModeId: string,
): IChatMode[] {
	if (!visibleModeIds?.length) {
		return [...modes];
	}
	return modes.filter(mode => isModeAllowedByVisibleIds(mode, visibleModeIds, currentModeId));
}

export function filterCustomModesForVisibleIds(
	modes: readonly IChatMode[],
	visibleModeIds: readonly string[] | undefined,
	currentModeId: string,
	defaultAgentId?: string,
): IChatMode[] {
	if (!visibleModeIds?.length) {
		return [...modes];
	}
	return modes.filter(mode => isModeAllowedByVisibleIds(mode, visibleModeIds, currentModeId, defaultAgentId));
}

export function resolveFallbackModeId(visibleModeIds: readonly string[]): string {
	for (const id of visibleModeIds) {
		if (id === ChatModeKind.Agent || id === ChatMode.Agent.id) {
			return ChatModeKind.Agent;
		}
	}
	return visibleModeIds[0] ?? ChatModeKind.Agent;
}
