/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Disposable, DisposableStore } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { CORE_AGENT_AGENTO11Y_CHANNEL_NAME, CoreAgentAgento11yChannelClient } from '../../../../platform/coreAgent/common/coreAgentAgento11yIpc.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IContextKey, IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IMainProcessService } from '../../../../platform/ipc/common/mainProcessService.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { IWorkbenchContribution, WorkbenchPhase, registerWorkbenchContribution2 } from '../../../common/contributions.js';
import { IRemoteAgentService } from '../../../services/remote/common/remoteAgentService.js';
import {
	CORE_AGENT_CONFIG_KEY,
	CoreAgentContextKeys,
	isCoreAgentProductEnabled,
} from '../../../services/chat/common/coreAgentMode.js';
import { ILanguageModelsService } from '../../chat/common/languageModels.js';
import { CORE_AGENT_VENDOR } from '../common/coreAgentConstants.js';
import { registerCoreAgentAgento11yHttpTransport } from '../common/harness/coreAgentAgento11y.js';
import { CoreAgentLmProvider } from './coreAgentLmProvider.js';

export class CoreAgentLmContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.coreAgentLm';

	private readonly _enabledContext: IContextKey<boolean>;
	private readonly _registrations = this._register(new DisposableStore());

	constructor(
		@IConfigurationService private readonly _configurationService: IConfigurationService,
		@IContextKeyService contextKeyService: IContextKeyService,
		@IInstantiationService private readonly _instantiationService: IInstantiationService,
		@ILanguageModelsService private readonly _languageModelsService: ILanguageModelsService,
		@ILogService private readonly _logService: ILogService,
		@IMainProcessService mainProcessService: IMainProcessService,
		@IRemoteAgentService remoteAgentService: IRemoteAgentService,
	) {
		super();

		this._enabledContext = CoreAgentContextKeys.enabled.bindTo(contextKeyService);
		this._registerCoreAgentAgento11yTransport(mainProcessService, remoteAgentService);

		this._register(this._configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(CORE_AGENT_CONFIG_KEY)) {
				this._update();
			}
		}));

		this._update();
	}

	private _registerCoreAgentAgento11yTransport(mainProcessService: IMainProcessService, remoteAgentService: IRemoteAgentService): void {
		registerCoreAgentAgento11yHttpTransport(async (url, body, headers) => {
			const args = { url, body, headers };
			const connection = remoteAgentService.getConnection();
			if (connection) {
				return connection.withChannel(CORE_AGENT_AGENTO11Y_CHANNEL_NAME, channel => {
					return new CoreAgentAgento11yChannelClient(channel).postJson(args, CancellationToken.None);
				});
			}
			return new CoreAgentAgento11yChannelClient(mainProcessService.getChannel(CORE_AGENT_AGENTO11Y_CHANNEL_NAME)).postJson(args, CancellationToken.None);
		});
		this._register({ dispose: () => registerCoreAgentAgento11yHttpTransport(undefined) });
	}

	private _update(): void {
		const productEnabled = isCoreAgentProductEnabled(this._configurationService);
		this._enabledContext.set(productEnabled);
		this._registrations.clear();

		if (!productEnabled) {
			return;
		}

		this._languageModelsService.deltaLanguageModelChatProviderDescriptors([{
			vendor: CORE_AGENT_VENDOR,
			displayName: localize('coreAgent.vendorDisplayName', 'Core Agent'),
			configuration: undefined,
			managementCommand: undefined,
			when: undefined,
		}], []);

		const provider = this._instantiationService.createInstance(CoreAgentLmProvider);
		this._registrations.add(this._languageModelsService.registerLanguageModelProvider(
			CORE_AGENT_VENDOR,
			provider,
		));
		provider.notifyModelsChanged();

		this._logService.info('[CoreAgent] Core Agent language model vendor registered.');
	}
}

export function registerCoreAgentContribution(): void {
	registerWorkbenchContribution2(CoreAgentLmContribution.ID, CoreAgentLmContribution, WorkbenchPhase.BlockRestore);
}
