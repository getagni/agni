/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable, DisposableStore } from '../../../../base/common/lifecycle.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IContextKey, IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { IRequestService } from '../../../../platform/request/common/request.js';
import { localize } from '../../../../nls.js';
import { IWorkbenchContribution, WorkbenchPhase, registerWorkbenchContribution2 } from '../../../common/contributions.js';
import {
	CORE_AGENT_CONFIG_KEY,
	CoreAgentContextKeys,
	isCoreAgentProductEnabled,
} from '../../../services/chat/common/coreAgentMode.js';
import { IChatAgentService } from '../../chat/common/participants/chatAgents.js';
import { CORE_AGENT_HELLO_AGENT_ID } from '../common/coreAgentConstants.js';
import { clearCoreAgentCustomModes, createCoreAgentPlanCustomMode, registerCoreAgentCustomMode } from '../common/coreAgentCustomModes.js';
import { CoreAgent, createCoreHelloAgentData } from './coreAgent.js';
import { registerCoreAgentToolsContribution } from './coreAgentTools.contribution.js';
import { initializeCoreAgentAgento11y, shutdownCoreAgentAgento11y } from '../common/harness/coreAgentAgento11y.js';

/**
 * Registers the in-workbench default chat agent (data + implementation).
 * Runs from shared chat contributions so panel chat always has a default agent
 * when {@link CORE_AGENT_CONFIG_KEY} is on, independent of LM provider timing.
 */
export class CoreAgentAgentsContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.coreAgentAgents';

	private readonly _enabledContext: IContextKey<boolean>;
	private readonly _registrations = this._register(new DisposableStore());

	constructor(
		@IConfigurationService private readonly _configurationService: IConfigurationService,
		@IContextKeyService contextKeyService: IContextKeyService,
		@IInstantiationService private readonly _instantiationService: IInstantiationService,
		@IChatAgentService private readonly _chatAgentService: IChatAgentService,
		@ILogService private readonly _logService: ILogService,
		@IRequestService requestService: IRequestService,
	) {
		super();

		this._enabledContext = CoreAgentContextKeys.enabled.bindTo(contextKeyService);
		this._update();
		this._register({ dispose: () => { void shutdownCoreAgentAgento11y(); } });
		void initializeCoreAgentAgento11y(requestService, this._logService).catch(err => {
			this._logService.warn('[CoreAgent] Agent Observability init failed', err);
		});

		this._register(this._configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(CORE_AGENT_CONFIG_KEY)) {
				this._update();
			}
		}));
	}

	private _update(): void {
		const productEnabled = isCoreAgentProductEnabled(this._configurationService);
		this._enabledContext.set(productEnabled);
		this._registrations.clear();
		clearCoreAgentCustomModes();

		if (!productEnabled) {
			return;
		}

		const agentData = createCoreHelloAgentData();
		this._registrations.add(this._chatAgentService.registerAgent(agentData.id, agentData));
		const agentImpl = this._registrations.add(this._instantiationService.createInstance(CoreAgent));
		this._registrations.add(this._chatAgentService.registerAgentImplementation(agentData.id, agentImpl));
		this._registrations.add(registerCoreAgentCustomMode(createCoreAgentPlanCustomMode(localize)));

		this._logService.info(`[CoreAgent] Default chat agent registered (${CORE_AGENT_HELLO_AGENT_ID}).`);
	}
}

export function registerCoreAgentAgentsContribution(): void {
	registerWorkbenchContribution2(CoreAgentAgentsContribution.ID, CoreAgentAgentsContribution, WorkbenchPhase.BlockStartup);
	registerCoreAgentToolsContribution();
}
