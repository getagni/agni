import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { localize } from '../../../../../nls.js';
import {
	CountTokensCallback,
	IPreparedToolInvocation,
	IToolData,
	IToolImpl,
	IToolInvocation,
	IToolInvocationPreparationContext,
	IToolResult,
	ToolDataSource,
	ToolProgress,
} from '../../../chat/common/tools/languageModelToolsService.js';
import { createToolSimpleTextResult } from '../../../chat/common/tools/builtinTools/toolHelpers.js';
import { CORE_AGENT_SHELL_JOB_TOOL_ID, CORE_AGENT_TOOL_OPENAI_NAMES } from '../coreAgentConstants.js';
import { createCoreAgentToolErrorResult, formatMissingParameterError, getStringParam, normalizeToolParameters } from './coreAgentToolUtils.js';
import { formatCoreAgentToolResult } from './coreAgentToolResult.js';

export type CoreAgentShellJobStatus = 'running' | 'completed' | 'failed' | 'cancelled';

export interface ICoreAgentShellJob {
	readonly id: string;
	readonly command: string;
	status: CoreAgentShellJobStatus;
	output: string;
	cancel: () => void;
}

export class CoreAgentShellJobRegistry {
	private readonly _jobs = new Map<string, ICoreAgentShellJob>();
	private _seq = 0;

	start(command: string, run: (token: CancellationToken) => Promise<{ output: string; failed?: boolean }>, token: CancellationToken): ICoreAgentShellJob {
		this._seq++;
		const id = `shell_job_${this._seq}`;
		const cts = token.isCancellationRequested ? undefined : undefined;
		let cancelled = false;
		const job: ICoreAgentShellJob = {
			id,
			command,
			status: 'running',
			output: '',
			cancel: () => {
				cancelled = true;
				job.status = 'cancelled';
			},
		};
		this._jobs.set(id, job);
		void run(token).then(result => {
			if (cancelled || job.status === 'cancelled') {
				job.output = result.output;
				return;
			}
			job.output = result.output;
			job.status = result.failed ? 'failed' : 'completed';
		}, err => {
			if (job.status !== 'cancelled') {
				job.status = 'failed';
				job.output = err instanceof Error ? err.message : String(err);
			}
		});
		void cts;
		return job;
	}

	get(id: string): ICoreAgentShellJob | undefined {
		return this._jobs.get(id);
	}
}

export const coreAgentShellJobRegistry = new CoreAgentShellJobRegistry();

export const CoreAgentRunShellJobToolData: IToolData = {
	id: CORE_AGENT_SHELL_JOB_TOOL_ID,
	toolReferenceName: CORE_AGENT_TOOL_OPENAI_NAMES.runShellJob,
	displayName: localize('coreAgent.runShellJob.displayName', 'Shell Job'),
	modelDescription: 'Use when you started a background run_shell job and need status or cancel. Do not use for ordinary one-shot commands. REQUIRED: jobId, action. Example: run_shell_job({"jobId":"shell_job_1","action":"status"})',
	source: ToolDataSource.Internal,
	alwaysDisplayInputOutput: true,
	inputSchema: {
		type: 'object',
		required: ['jobId', 'action'],
		properties: {
			jobId: { type: 'string' },
			action: { type: 'string', enum: ['status', 'cancel'] },
		},
	},
};

export class CoreAgentRunShellJobTool implements IToolImpl {

	constructor(private readonly _registry: CoreAgentShellJobRegistry = coreAgentShellJobRegistry) { }

	async prepareToolInvocation(context: IToolInvocationPreparationContext, _token: CancellationToken): Promise<IPreparedToolInvocation | undefined> {
		const params = normalizeToolParameters(context.parameters);
		const action = getStringParam(params, ['action']) ?? 'status';
		return {
			invocationMessage: localize('coreAgent.runShellJob.invocation', 'Shell job {0}', action),
			pastTenseMessage: localize('coreAgent.runShellJob.pastTense', 'Checked shell job {0}', action),
		};
	}

	async invoke(invocation: IToolInvocation, _countTokens: CountTokensCallback, _progress: ToolProgress, _token: CancellationToken): Promise<IToolResult> {
		const params = normalizeToolParameters(invocation.parameters);
		const jobId = getStringParam(params, ['jobId', 'id']);
		const action = getStringParam(params, ['action']) ?? 'status';
		if (!jobId) {
			return createCoreAgentToolErrorResult(formatMissingParameterError('run_shell_job', 'jobId', 'run_shell_job({ "jobId": "shell_job_1", "action": "status" })'));
		}
		const job = this._registry.get(jobId);
		if (!job) {
			return createCoreAgentToolErrorResult(`Unknown shell job: ${jobId}`);
		}
		if (action === 'cancel') {
			job.cancel();
		}
		return createToolSimpleTextResult(formatCoreAgentToolResult({
			status: job.status === 'failed' ? 'error' : 'ok',
			summary: `job ${job.id} ${job.status}`,
			details: job.output || '(no output yet)',
		}));
	}
}
