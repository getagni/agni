/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../base/common/cancellation.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { IMainProcessService } from '../../../../platform/ipc/common/mainProcessService.js';
import { IRemoteAgentService } from '../../../services/remote/common/remoteAgentService.js';
import { ICoreAgentRunShellService } from '../common/coreAgentRunShellService.js';
import { CORE_AGENT_RUN_SHELL_CHANNEL_NAME, CoreAgentRunShellChannelClient, type ICoreAgentRunShellExecuteArgs, type ICoreAgentRunShellExecuteResult } from '../../../../platform/coreAgent/common/coreAgentRunShellIpc.js';

export class CoreAgentRunShellService implements ICoreAgentRunShellService {

	declare readonly _serviceBrand: undefined;

	constructor(
		@IMainProcessService private readonly _mainProcessService: IMainProcessService,
		@IRemoteAgentService private readonly _remoteAgentService: IRemoteAgentService,
	) { }

	async execute(args: ICoreAgentRunShellExecuteArgs, token: CancellationToken): Promise<ICoreAgentRunShellExecuteResult> {
		const connection = this._remoteAgentService.getConnection();
		if (connection) {
			return connection.withChannel(CORE_AGENT_RUN_SHELL_CHANNEL_NAME, channel => {
				const client = new CoreAgentRunShellChannelClient(channel);
				return client.execute(args, token);
			});
		}

		const channel = this._mainProcessService.getChannel(CORE_AGENT_RUN_SHELL_CHANNEL_NAME);
		return new CoreAgentRunShellChannelClient(channel).execute(args, token);
	}
}

registerSingleton(ICoreAgentRunShellService, CoreAgentRunShellService, InstantiationType.Delayed);
