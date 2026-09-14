import { CancellationToken } from '../../../base/common/cancellation.js';
import type { ICoreAgentAgento11yHttp, ICoreAgentAgento11yPostJsonArgs, ICoreAgentAgento11yPostJsonResult } from '../common/coreAgentAgento11yIpc.js';

const POST_TIMEOUT_MS = 30_000;
const MAX_TEXT_CHARS = 4_000;

export class CoreAgentAgento11yHttpExecutor implements ICoreAgentAgento11yHttp {

	async postJson(args: ICoreAgentAgento11yPostJsonArgs, token: CancellationToken): Promise<ICoreAgentAgento11yPostJsonResult> {
		const controller = new AbortController();
		const timer = setTimeout(() => controller.abort(), POST_TIMEOUT_MS);
		const cancel = token.onCancellationRequested(() => controller.abort());
		try {
			const response = await fetch(args.url, {
				method: 'POST',
				headers: args.headers,
				body: args.body,
				signal: controller.signal,
			});
			const text = await response.text();
			return {
				status: response.status,
				text: text.length > MAX_TEXT_CHARS ? text.slice(0, MAX_TEXT_CHARS) : text,
			};
		} finally {
			clearTimeout(timer);
			cancel.dispose();
		}
	}
}
