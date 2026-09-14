import { CancellationToken } from '../../../base/common/cancellation.js';
import { Event } from '../../../base/common/event.js';
import { IChannel, IServerChannel } from '../../../base/parts/ipc/common/ipc.js';

export const CORE_AGENT_AGENTO11Y_CHANNEL_NAME = 'coreAgentAgento11y';

export interface ICoreAgentAgento11yPostJsonArgs {
	readonly url: string;
	readonly body: string;
	readonly headers: Record<string, string>;
}

export interface ICoreAgentAgento11yPostJsonResult {
	readonly status: number;
	readonly text: string;
}

export interface ICoreAgentAgento11yHttp {
	postJson(args: ICoreAgentAgento11yPostJsonArgs, token: CancellationToken): Promise<ICoreAgentAgento11yPostJsonResult>;
}

export class CoreAgentAgento11yChannel implements IServerChannel {

	constructor(private readonly http: ICoreAgentAgento11yHttp) { }

	listen<T>(_context: unknown, _event: string): Event<T> {
		throw new Error('Invalid listen');
	}

	call<T>(_context: unknown, command: string, arg?: unknown, cancellationToken?: CancellationToken): Promise<T> {
		switch (command) {
			case 'postJson':
				return this.http.postJson(arg as ICoreAgentAgento11yPostJsonArgs, cancellationToken ?? CancellationToken.None) as Promise<T>;
		}
		throw new Error(`Invalid call: ${command}`);
	}
}

export class CoreAgentAgento11yChannelClient implements ICoreAgentAgento11yHttp {
	constructor(private readonly channel: IChannel) { }

	postJson(args: ICoreAgentAgento11yPostJsonArgs, token: CancellationToken): Promise<ICoreAgentAgento11yPostJsonResult> {
		return this.channel.call<ICoreAgentAgento11yPostJsonResult>('postJson', args, token);
	}
}
