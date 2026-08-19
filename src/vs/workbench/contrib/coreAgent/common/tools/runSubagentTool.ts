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
import { CORE_AGENT_MAX_SUBAGENT_TURNS, CORE_AGENT_RUN_SUBAGENT_TOOL_ID, CORE_AGENT_TOOL_OPENAI_NAMES } from '../coreAgentConstants.js';
import { createCoreAgentToolErrorResult, formatMissingParameterError, getStringParam, normalizeToolParameters } from './coreAgentToolUtils.js';
import { formatCoreAgentToolResult } from './coreAgentToolResult.js';

export interface ICoreAgentSubagentInput {
	readonly prompt: string;
	readonly description: string;
	readonly maxTurns: number;
	readonly readOnly: boolean;
	readonly allowedTools?: readonly string[];
}

/** Nested runner hook. Not registered until a child harness is wired. */
export type CoreAgentSubagentRunner = (input: ICoreAgentSubagentInput, token: CancellationToken) => Promise<string>;

export const CoreAgentRunSubagentToolData: IToolData = {
	id: CORE_AGENT_RUN_SUBAGENT_TOOL_ID,
	toolReferenceName: CORE_AGENT_TOOL_OPENAI_NAMES.runSubagent,
	displayName: localize('coreAgent.runSubagent.displayName', 'Run Subagent'),
	modelDescription: 'Use when noisy exploration or independent verification can be isolated. Do not use for choosing the target surface or applying the parent\'s file mutations. Default is read-only. REQUIRED: prompt, description. Optional: maxTurns, readOnly, allowedTools. The parent remains responsible for integration and task_complete.',
	source: ToolDataSource.Internal,
	alwaysDisplayInputOutput: true,
	inputSchema: {
		type: 'object',
		required: ['prompt', 'description'],
		properties: {
			prompt: { type: 'string', description: 'Detailed task for the subagent, including the exact evidence to return.' },
			description: { type: 'string', description: 'Short label for the UI.' },
			maxTurns: { type: 'number', description: `Maximum nested tool iterations. Capped at ${CORE_AGENT_MAX_SUBAGENT_TURNS}.` },
			readOnly: { type: 'boolean', description: 'Defaults to true. Parallel writes require isolated ownership and are rejected by default.' },
			allowedTools: { type: 'array', items: { type: 'string' }, description: 'Optional allow-list of tool names.' },
		},
	},
};

export function parseSubagentParams(parameters: unknown): { ok: true; input: ICoreAgentSubagentInput } | { ok: false; error: string } {
	const params = normalizeToolParameters(parameters);
	const prompt = getStringParam(params, ['prompt', 'task']);
	const description = getStringParam(params, ['description', 'title']) ?? 'subagent';
	if (!prompt) {
		return { ok: false, error: formatMissingParameterError('run_subagent', 'prompt', 'run_subagent({ "prompt": "...", "description": "explore auth" })') };
	}
	const maxTurnsRaw = typeof params.maxTurns === 'number' ? params.maxTurns : CORE_AGENT_MAX_SUBAGENT_TURNS;
	const maxTurns = Math.max(1, Math.min(CORE_AGENT_MAX_SUBAGENT_TURNS, Math.floor(maxTurnsRaw)));
	const readOnly = params.readOnly !== false;
	const allowedTools = Array.isArray(params.allowedTools)
		? params.allowedTools.filter((name): name is string => typeof name === 'string')
		: undefined;
	if (!readOnly) {
		return { ok: false, error: 'Subagent writes are disabled unless the parent grants an isolated worktree. Keep readOnly true.' };
	}
	return { ok: true, input: { prompt, description, maxTurns, readOnly, allowedTools } };
}

export class CoreAgentRunSubagentTool implements IToolImpl {

	constructor(private readonly _runner?: CoreAgentSubagentRunner) { }

	async prepareToolInvocation(context: IToolInvocationPreparationContext, _token: CancellationToken): Promise<IPreparedToolInvocation | undefined> {
		const parsed = parseSubagentParams(context.parameters);
		const label = parsed.ok ? parsed.input.description : 'subagent';
		return {
			invocationMessage: localize('coreAgent.runSubagent.invocation', 'Running subagent: {0}', label),
			pastTenseMessage: localize('coreAgent.runSubagent.pastTense', 'Ran subagent: {0}', label),
		};
	}

	async invoke(invocation: IToolInvocation, _countTokens: CountTokensCallback, _progress: ToolProgress, token: CancellationToken): Promise<IToolResult> {
		const parsed = parseSubagentParams(invocation.parameters);
		if (!parsed.ok) {
			return createCoreAgentToolErrorResult(parsed.error);
		}
		if (!this._runner) {
			return createCoreAgentToolErrorResult('Subagent runner is not available in this session.');
		}
		try {
			const report = await this._runner(parsed.input, token);
			return createToolSimpleTextResult(formatCoreAgentToolResult({
				status: 'ok',
				summary: `Subagent finished: ${parsed.input.description}`,
				details: report,
			}));
		} catch (err) {
			const message = err instanceof Error ? err.message : String(err);
			return createCoreAgentToolErrorResult(message);
		}
	}
}
