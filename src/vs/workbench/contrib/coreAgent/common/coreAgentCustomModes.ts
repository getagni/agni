/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter, Event } from '../../../../base/common/event.js';
import { IDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import { ICustomAgent, PromptsStorage } from '../../chat/common/promptSyntax/service/promptsService.js';
import { Target } from '../../chat/common/promptSyntax/promptTypes.js';
import { CORE_AGENT_HELLO_AGENT_ID } from './coreAgentConstants.js';

export const CORE_AGENT_PLAN_MODE_URI = URI.parse('vscode-core-agent://modes/plan');

const _onDidChange = new Emitter<void>();
export const onDidChangeCoreAgentCustomModes: Event<void> = _onDidChange.event;

const customModes: ICustomAgent[] = [];

export function registerCoreAgentCustomMode(agent: ICustomAgent): IDisposable {
	customModes.push(agent);
	_onDidChange.fire();
	return toDisposable(() => {
		const index = customModes.indexOf(agent);
		if (index >= 0) {
			customModes.splice(index, 1);
			_onDidChange.fire();
		}
	});
}

export function getCoreAgentCustomModes(): readonly ICustomAgent[] {
	return customModes;
}

export function clearCoreAgentCustomModes(): void {
	if (customModes.length > 0) {
		customModes.length = 0;
		_onDidChange.fire();
	}
}

export function createCoreAgentPlanCustomMode(localize: (key: string, message: string) => string): ICustomAgent {
	return {
		id: CORE_AGENT_PLAN_MODE_URI.toString(),
		uri: CORE_AGENT_PLAN_MODE_URI,
		name: 'plan',
		description: localize('coreAgent.planMode.description', 'Research and produce an implementation plan'),
		target: Target.Undefined,
		visibility: { userInvocable: true, agentInvocable: false },
		agentInstructions: { content: '', toolReferences: [] },
		agents: [CORE_AGENT_HELLO_AGENT_ID],
		source: { storage: PromptsStorage.builtIn },
		enabled: true,
	};
}
