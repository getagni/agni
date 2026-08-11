/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../base/common/cancellation.js';
import { Event } from '../../../base/common/event.js';
import { IChannel, IServerChannel } from '../../../base/parts/ipc/common/ipc.js';

export const CORE_AGENT_RUN_SHELL_CHANNEL_NAME = 'coreAgentRunShell';

export interface ICoreAgentRunShellExecuteArgs {
	readonly commandLine: string;
	readonly cwd: string;
	readonly timeoutMs: number;
}

export interface ICoreAgentRunShellExecuteResult {
	readonly exitCode: number;
	readonly stdout: string;
	readonly stderr: string;
	readonly timedOut: boolean;
}

export interface ICoreAgentRunShellExecutor {
	execute(args: ICoreAgentRunShellExecuteArgs, token: CancellationToken): Promise<ICoreAgentRunShellExecuteResult>;
}

export class CoreAgentRunShellChannel implements IServerChannel {

	constructor(private readonly executor: ICoreAgentRunShellExecutor) { }

	listen<T>(_context: unknown, _event: string): Event<T> {
		throw new Error('Invalid listen');
	}

	call<T>(_context: unknown, command: string, arg?: unknown, cancellationToken?: CancellationToken): Promise<T> {
		switch (command) {
			case 'execute':
				return this.executor.execute(arg as ICoreAgentRunShellExecuteArgs, cancellationToken ?? CancellationToken.None) as Promise<T>;
		}
		throw new Error(`Invalid call: ${command}`);
	}
}

export class CoreAgentRunShellChannelClient implements ICoreAgentRunShellExecutor {
	constructor(private readonly channel: IChannel) { }

	execute(args: ICoreAgentRunShellExecuteArgs, token: CancellationToken): Promise<ICoreAgentRunShellExecuteResult> {
		return this.channel.call<ICoreAgentRunShellExecuteResult>('execute', args, token);
	}
}
