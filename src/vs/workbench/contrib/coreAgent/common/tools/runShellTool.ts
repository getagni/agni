/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { localize } from '../../../../../nls.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { ITerminalSandboxService, TerminalSandboxPrerequisiteCheck } from '../../../../../platform/sandbox/common/terminalSandboxService.js';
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
import {
	CORE_AGENT_RUN_SHELL_TOOL_ID,
	CORE_AGENT_SHELL_DEFAULT_TIMEOUT_MS,
	CORE_AGENT_SHELL_MAX_TIMEOUT_MS,
} from '../coreAgentConstants.js';
import { ICoreAgentRunShellService } from '../coreAgentRunShellService.js';
import {
	createCoreAgentToolErrorResult,
	formatMissingParameterError,
	getStringParam,
	normalizeToolParameters,
	resolveCoreAgentToolPath,
} from './coreAgentToolUtils.js';
import { formatRunShellResultForModel, parseTimeoutMs } from './runShellOutput.js';
import { coreAgentShellJobRegistry } from './runShellJobTool.js';
import { formatCoreAgentToolResult } from './coreAgentToolResult.js';

export interface ICoreAgentRunShellParams {
	command: string;
	workingDirectory?: string;
	description?: string;
	timeoutMs?: number;
}

export const CoreAgentRunShellToolData: IToolData = {
	id: CORE_AGENT_RUN_SHELL_TOOL_ID,
	toolReferenceName: 'run_shell',
	displayName: localize('coreAgent.runShell.displayName', 'Run Shell Command'),
	modelDescription: 'Run a one-shot shell command in a sandboxed isolated subprocess. Each call starts fresh — no shared session with the user terminal. Requires agent sandboxing to be enabled. REQUIRED: "command". Example: run_shell({"command":"npm test"})',
	source: ToolDataSource.Internal,
	icon: Codicon.terminalSecure,
	alwaysDisplayInputOutput: true,
	inputSchema: {
		type: 'object',
		required: ['command'],
		properties: {
			command: { type: 'string', description: 'Shell command to execute. Always required.' },
			workingDirectory: { type: 'string', description: 'Workspace-relative or absolute working directory. Defaults to the first workspace folder root.' },
			description: { type: 'string', description: 'Short human-readable description of what the command does (for UI only).' },
			timeoutMs: { type: 'number', description: 'Timeout in milliseconds. Defaults to 120000.' },
			background: { type: 'boolean', description: 'If true, start a long-running job and return a jobId. Use run_shell_job to poll or cancel. Only for builds, watchers, and servers.' },
		},
	},
};

export type ParsedRunShellParams =
	| { ok: true; command: string; workingDirectory?: string; description?: string; timeoutMs: number; background: boolean }
	| { ok: false; error: string };

export function parseRunShellParams(parameters: unknown): ParsedRunShellParams {
	const params = normalizeToolParameters(parameters);
	const command = getStringParam(params, ['command', 'cmd', 'shellCommand']);
	if (!command) {
		return {
			ok: false,
			error: formatMissingParameterError(
				'run_shell',
				'command',
				'run_shell({ "command": "npm test" })',
				'run_shell({ "command": "git status" })',
			),
		};
	}

	const workingDirectory = getStringParam(params, ['workingDirectory', 'cwd', 'working_directory']);
	const description = getStringParam(params, ['description', 'desc']);
	const timeoutMs = parseTimeoutMs(params.timeoutMs, CORE_AGENT_SHELL_DEFAULT_TIMEOUT_MS, CORE_AGENT_SHELL_MAX_TIMEOUT_MS);

	return { ok: true, command, workingDirectory, description, timeoutMs, background: params.background === true || params.block_until_ms === 0 };
}

export class CoreAgentRunShellTool implements IToolImpl {

	constructor(
		@ICoreAgentRunShellService private readonly _runShellService: ICoreAgentRunShellService,
		@ITerminalSandboxService private readonly _terminalSandboxService: ITerminalSandboxService,
		@IWorkspaceContextService private readonly _workspaceContextService: IWorkspaceContextService,
	) { }

	async prepareToolInvocation(context: IToolInvocationPreparationContext, _token: CancellationToken): Promise<IPreparedToolInvocation | undefined> {
		const parsed = parseRunShellParams(context.parameters);
		const label = parsed.ok ? (parsed.description ?? parsed.command) : '?';
		return {
			invocationMessage: localize('coreAgent.runShell.invocation', 'Running shell command: {0}', label),
			pastTenseMessage: localize('coreAgent.runShell.pastTense', 'Ran shell command: {0}', label),
			icon: Codicon.terminalSecure,
		};
	}

	async invoke(invocation: IToolInvocation, _countTokens: CountTokensCallback, _progress: ToolProgress, token: CancellationToken): Promise<IToolResult> {
		const parsed = parseRunShellParams(invocation.parameters);
		if (!parsed.ok) {
			return createCoreAgentToolErrorResult(parsed.error);
		}

		const folders = this._workspaceContextService.getWorkspace().folders;
		if (folders.length === 0) {
			return createCoreAgentToolErrorResult(localize('coreAgent.runShell.noWorkspace', 'No workspace folder is open.'));
		}

		const workspaceRoot = folders[0]!.uri;
		let cwdUri;
		try {
			cwdUri = parsed.workingDirectory
				? resolveCoreAgentToolPath(parsed.workingDirectory, workspaceRoot, this._workspaceContextService)
				: workspaceRoot;
		} catch (err) {
			const message = err instanceof Error ? err.message : String(err);
			return createCoreAgentToolErrorResult(message);
		}

		const prereqs = await this._terminalSandboxService.checkForSandboxingPrereqs();
		if (!prereqs.enabled) {
			return createCoreAgentToolErrorResult(localize(
				'coreAgent.runShell.sandboxDisabled',
				'Agent sandboxing is disabled. Enable {0} to run shell commands.',
				'chat.agent.sandbox.enabled',
			));
		}

		if (prereqs.failedCheck !== undefined) {
			return createCoreAgentToolErrorResult(formatSandboxPrerequisiteError(prereqs.failedCheck, prereqs.missingDependencies));
		}

		const wrapResult = await this._terminalSandboxService.wrapCommand(parsed.command, false, undefined, cwdUri);
		if (wrapResult.requiresUnsandboxConfirmation || wrapResult.requiresAllowNetworkConfirmation) {
			return createCoreAgentToolErrorResult(localize(
				'coreAgent.runShell.blockedBySandbox',
				'Command blocked by sandbox policy. Adjust sandbox settings or simplify the command.',
			));
		}
		if (!wrapResult.isSandboxWrapped) {
			return createCoreAgentToolErrorResult(localize(
				'coreAgent.runShell.requiresSandbox',
				'Command must run sandboxed. Enable agent sandboxing or adjust the command.',
			));
		}

		try {
			if (parsed.background) {
				const job = coreAgentShellJobRegistry.start(parsed.command, async jobToken => {
					const result = await this._runShellService.execute({
						commandLine: wrapResult.command,
						cwd: cwdUri.fsPath,
						timeoutMs: parsed.timeoutMs,
					}, jobToken);
					const output = formatRunShellResultForModel(result.stdout, result.stderr, result.exitCode, result.timedOut);
					return { output, failed: result.exitCode !== 0 || result.timedOut };
				}, token);
				return createToolSimpleTextResult(formatCoreAgentToolResult({
					status: 'ok',
					summary: `Started background job ${job.id}`,
					details: `Use run_shell_job({ "jobId": "${job.id}", "action": "status" }) to poll.`,
				}));
			}

			const result = await this._runShellService.execute({
				commandLine: wrapResult.command,
				cwd: cwdUri.fsPath,
				timeoutMs: parsed.timeoutMs,
			}, token);

			const text = formatRunShellResultForModel(result.stdout, result.stderr, result.exitCode, result.timedOut);
			if (result.exitCode !== 0 || result.timedOut) {
				return createCoreAgentToolErrorResult(text);
			}
			return createToolSimpleTextResult(text);
		} catch (err) {
			const message = err instanceof Error ? err.message : String(err);
			return createCoreAgentToolErrorResult(localize('coreAgent.runShell.failed', 'Shell command failed: {0}', message));
		}
	}
}

function formatSandboxPrerequisiteError(failedCheck: TerminalSandboxPrerequisiteCheck, missingDependencies?: string[]): string {
	switch (failedCheck) {
		case TerminalSandboxPrerequisiteCheck.Config:
			return localize('coreAgent.runShell.sandboxConfig', 'Sandbox is enabled but configuration could not be created.');
		case TerminalSandboxPrerequisiteCheck.Dependencies:
			return localize('coreAgent.runShell.sandboxDependencies', 'Sandbox dependencies are missing: {0}', missingDependencies?.join(', ') ?? 'unknown');
		case TerminalSandboxPrerequisiteCheck.Bubblewrap:
			return localize('coreAgent.runShell.sandboxBubblewrap', 'Bubblewrap is installed but not usable for sandboxing.');
		default:
			return localize('coreAgent.runShell.sandboxUnavailable', 'Sandbox prerequisites are not satisfied.');
	}
}
