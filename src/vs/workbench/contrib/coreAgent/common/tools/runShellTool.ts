/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { MarkdownString } from '../../../../../base/common/htmlContent.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize } from '../../../../../nls.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { ITerminalSandboxService, TerminalSandboxPrerequisiteCheck } from '../../../../../platform/sandbox/common/terminalSandboxService.js';
import { AgentSandboxSettingId } from '../../../../../platform/sandbox/common/settings.js';
import {
	CountTokensCallback,
	IPreparedToolInvocation,
	IToolConfirmationMessages,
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
	/**
	 * Request that the command run outside the sandbox (full filesystem + network
	 * access). The user is asked to confirm before the command runs. Only honored
	 * when `chat.agent.sandbox.allowUnsandboxedCommands` is enabled.
	 */
	requestUnsandboxedExecution?: boolean;
	/**
	 * Short explanation of why unsandboxed access is required. Provide when
	 * `requestUnsandboxedExecution` is true.
	 */
	requestUnsandboxedExecutionReason?: string;
	/**
	 * Request that the sandboxed command run with unrestricted network access
	 * (filesystem sandbox stays in place). The user is asked to confirm before
	 * the command runs. Only honored when `chat.agent.sandbox.retryWithAllowNetworkRequests`
	 * is enabled. Prefer this over `requestUnsandboxedExecution` for network-only needs.
	 */
	requestAllowNetwork?: boolean;
	/**
	 * Short explanation of why unrestricted network access is required. Provide
	 * when `requestAllowNetwork` is true.
	 */
	requestAllowNetworkReason?: string;
}

export const CoreAgentRunShellToolData: IToolData = {
	id: CORE_AGENT_RUN_SHELL_TOOL_ID,
	toolReferenceName: 'run_shell',
	displayName: localize('coreAgent.runShell.displayName', 'Run Shell Command'),
	modelDescription: 'Run a one-shot shell command in a sandboxed isolated subprocess. Each call starts fresh — no shared session with the user terminal. Requires agent sandboxing to be enabled. REQUIRED: "command". Example: run_shell({"command":"npm test"}). When the sandbox blocks a command (e.g. it needs network access the sandbox denies), the user is asked for permission to run it unsandboxed or with unrestricted network; you can also request that proactively with requestUnsandboxedExecution (full filesystem+network access) or requestAllowNetwork (network only, filesystem still sandboxed) plus a short reason.',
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
			requestUnsandboxedExecution: { type: 'boolean', description: 'Request that the command run outside the sandbox with full filesystem and network access. The user is asked to confirm before the command runs. Only honored when chat.agent.sandbox.allowUnsandboxedCommands is enabled.' },
			requestUnsandboxedExecutionReason: { type: 'string', description: 'Short explanation of why unsandboxed access is required. Provide when requestUnsandboxedExecution is true.' },
			requestAllowNetwork: { type: 'boolean', description: 'Request that the sandboxed command run with unrestricted network access (the filesystem sandbox stays in place). The user is asked to confirm before the command runs. Only honored when chat.agent.sandbox.retryWithAllowNetworkRequests is enabled. Prefer this over requestUnsandboxedExecution for network-only needs.' },
			requestAllowNetworkReason: { type: 'string', description: 'Short explanation of why unrestricted network access is required. Provide when requestAllowNetwork is true.' },
		},
	},
};

export type ParsedRunShellParams =
	| { ok: true; command: string; workingDirectory?: string; description?: string; timeoutMs: number; background: boolean; requestUnsandboxedExecution: boolean; requestUnsandboxedExecutionReason?: string; requestAllowNetwork: boolean; requestAllowNetworkReason?: string }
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

	return {
		ok: true,
		command,
		workingDirectory,
		description,
		timeoutMs,
		background: params.background === true || params.block_until_ms === 0,
		requestUnsandboxedExecution: params.requestUnsandboxedExecution === true,
		requestUnsandboxedExecutionReason: getStringParam(params, ['requestUnsandboxedExecutionReason']),
		requestAllowNetwork: params.requestAllowNetwork === true,
		requestAllowNetworkReason: getStringParam(params, ['requestAllowNetworkReason']),
	};
}

export class CoreAgentRunShellTool implements IToolImpl {

	constructor(
		@ICoreAgentRunShellService private readonly _runShellService: ICoreAgentRunShellService,
		@ITerminalSandboxService private readonly _terminalSandboxService: ITerminalSandboxService,
		@IWorkspaceContextService private readonly _workspaceContextService: IWorkspaceContextService,
		@IConfigurationService private readonly _configurationService: IConfigurationService,
	) { }

	async prepareToolInvocation(context: IToolInvocationPreparationContext, token: CancellationToken): Promise<IPreparedToolInvocation | undefined> {
		const parsed = parseRunShellParams(context.parameters);
		const label = parsed.ok ? (parsed.description ?? parsed.command) : '?';
		const base: IPreparedToolInvocation = {
			invocationMessage: localize('coreAgent.runShell.invocation', 'Running shell command: {0}', label),
			pastTenseMessage: localize('coreAgent.runShell.pastTense', 'Ran shell command: {0}', label),
			icon: Codicon.terminalSecure,
		};

		if (!parsed.ok) {
			return base;
		}

		// Detect sandbox policy blocks (and honor explicit unsandboxed / allow-network
		// requests) here, before the chat confirmation gate, so the user can approve
		// running the command outside / relaxed from the sandbox instead of the tool
		// hard-erroring. Approval flows through the standard chat Accept/Decline UI;
		// on Decline the invocation is cancelled and invoke() is never reached.
		const confirmation = await this._resolveSandboxConfirmation(parsed, context.workingDirectory, token);
		if (confirmation) {
			return { ...base, confirmationMessages: confirmation };
		}

		return base;
	}

	/**
	 * Wraps the command against the current sandbox policy and, when the sandbox
	 * would block the command (or the model explicitly requested unsandboxed /
	 * unrestricted-network execution), builds the confirmation prompt shown to the
	 * user. Returns `undefined` when the command runs sandboxed without prompts.
	 */
	private async _resolveSandboxConfirmation(
		parsed: Extract<ParsedRunShellParams, { ok: true }>,
		sessionWorkingDirectory: URI | undefined,
		token: CancellationToken,
	): Promise<IToolConfirmationMessages | undefined> {
		if (token.isCancellationRequested) {
			return undefined;
		}

		const prereqs = await this._terminalSandboxService.checkForSandboxingPrereqs();
		if (!prereqs.enabled || prereqs.failedCheck !== undefined) {
			// Prerequisite failures are reported as tool errors from invoke(); there is
			// nothing the user can approve here that would let the command run.
			return undefined;
		}

		const cwdUri = this._resolveCwd(parsed, sessionWorkingDirectory);
		if (!cwdUri) {
			return undefined;
		}

		const allowUnsandboxedCommands = this._configurationService.getValue<boolean>(AgentSandboxSettingId.AgentSandboxAllowUnsandboxedCommands) === true;
		const retryWithAllowNetworkRequests = this._configurationService.getValue<boolean>(AgentSandboxSettingId.AgentSandboxRetryWithAllowNetworkRequests) === true;

		// The model can proactively request a relaxation for needs the static domain
		// analysis would miss (e.g. a command that resolves a host at runtime). Only
		// honor these when the corresponding setting permits them, and only ask the
		// user (never auto-run).
		const requestUnsandboxedExecution = parsed.requestUnsandboxedExecution && allowUnsandboxedCommands;
		const requestAllowNetwork = parsed.requestAllowNetwork && retryWithAllowNetworkRequests && !requestUnsandboxedExecution;

		let wrapResult;
		try {
			wrapResult = await this._terminalSandboxService.wrapCommand(
				parsed.command,
				requestUnsandboxedExecution,
				undefined,
				cwdUri,
				undefined,
				requestAllowNetwork,
			);
		} catch {
			// Wrapping errors (e.g. transient config refresh failures) surface as tool
			// errors from invoke() so the model can react, rather than as a prompt.
			return undefined;
		}

		const requiresUnsandboxConfirmation = wrapResult.requiresUnsandboxConfirmation === true || requestUnsandboxedExecution;
		const requiresAllowNetworkConfirmation = wrapResult.requiresAllowNetworkConfirmation === true || requestAllowNetwork;

		if (!requiresUnsandboxConfirmation && !requiresAllowNetworkConfirmation) {
			return undefined;
		}

		const blockedDomains = wrapResult.blockedDomains;
		if (requiresUnsandboxConfirmation) {
			const domains = blockedDomains?.length ? blockedDomains.join(', ') : localize('coreAgent.runShell.confirm.unsandboxed.unknownDomains', '(not statically detected)');
			return {
				title: localize('coreAgent.runShell.confirm.unsandboxed.title', 'Run `{0}` outside the sandbox?', parsed.command),
				message: new MarkdownString(localize(
					'coreAgent.runShell.confirm.unsandboxed.message',
					'The sandbox would block this command. Running it outside the sandbox grants full filesystem and network access.\n\nBlocked: {0}\n\nReason: {1}',
					domains,
					parsed.requestUnsandboxedExecutionReason ?? localize('coreAgent.runShell.confirm.unsandboxed.defaultReason', 'The agent indicated this command needs unsandboxed access.'),
				)),
			};
		}

		const domains = blockedDomains?.length ? blockedDomains.join(', ') : localize('coreAgent.runShell.confirm.allowNetwork.unknownDomains', '(not statically detected)');
		return {
			title: localize('coreAgent.runShell.confirm.allowNetwork.title', 'Allow unrestricted network for `{0}`?', parsed.command),
			message: new MarkdownString(localize(
				'coreAgent.runShell.confirm.allowNetwork.message',
				'The sandbox would block network access for this command. The filesystem sandbox stays in place; only the network is unrestricted.\n\nBlocked: {0}\n\nReason: {1}',
				domains,
				parsed.requestAllowNetworkReason ?? localize('coreAgent.runShell.confirm.allowNetwork.defaultReason', 'The agent indicated this sandboxed command needs unrestricted network access.'),
			)),
		};
	}

	private _resolveCwd(parsed: Extract<ParsedRunShellParams, { ok: true }>, sessionWorkingDirectory: URI | undefined): URI | undefined {
		const folders = this._workspaceContextService.getWorkspace().folders;
		const workspaceRoot = folders[0]?.uri;
		try {
			return parsed.workingDirectory
				? resolveCoreAgentToolPath(parsed.workingDirectory, sessionWorkingDirectory ?? workspaceRoot, this._workspaceContextService)
				: (sessionWorkingDirectory ?? workspaceRoot);
		} catch {
			return undefined;
		}
	}

	async invoke(invocation: IToolInvocation, _countTokens: CountTokensCallback, _progress: ToolProgress, token: CancellationToken): Promise<IToolResult> {
		const parsed = parseRunShellParams(invocation.parameters);
		if (!parsed.ok) {
			return createCoreAgentToolErrorResult(parsed.error);
		}

		const cwdUri = this._resolveCwd(parsed, invocation.context?.workingDirectory);
		if (!cwdUri) {
			return createCoreAgentToolErrorResult(localize('coreAgent.runShell.noWorkspace', 'No workspace folder is open.'));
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

		const allowUnsandboxedCommands = this._configurationService.getValue<boolean>(AgentSandboxSettingId.AgentSandboxAllowUnsandboxedCommands) === true;
		const retryWithAllowNetworkRequests = this._configurationService.getValue<boolean>(AgentSandboxSettingId.AgentSandboxRetryWithAllowNetworkRequests) === true;

		// Re-resolve the sandbox wrap. prepareToolInvocation surfaces a confirmation
		// (sandbox block or explicit request) before the chat Accept/Decline gate. On
		// Accept the invocation proceeds; on Decline it is cancelled before invoke() runs.
		// So reaching here implies the user approved whichever relaxation the sandbox
		// flagged. Derive the approved relaxation from a fresh wrap: the explicit model
		// request wins; otherwise mirror the static block the sandbox reported.
		const explicitUnsandboxed = parsed.requestUnsandboxedExecution && allowUnsandboxedCommands;
		const explicitAllowNetwork = parsed.requestAllowNetwork && retryWithAllowNetworkRequests && !explicitUnsandboxed;
		const probeWrap = await this._terminalSandboxService.wrapCommand(parsed.command, false, undefined, cwdUri);
		const approvedUnsandboxed = explicitUnsandboxed || (probeWrap.requiresUnsandboxConfirmation === true && allowUnsandboxedCommands);
		const approvedAllowNetwork = !approvedUnsandboxed && (explicitAllowNetwork || (probeWrap.requiresAllowNetworkConfirmation === true && retryWithAllowNetworkRequests));

		const wrapResult = await this._terminalSandboxService.wrapCommand(
			parsed.command,
			approvedUnsandboxed,
			undefined,
			cwdUri,
			undefined,
			approvedAllowNetwork,
		);

		if (!wrapResult.isSandboxWrapped && !approvedUnsandboxed) {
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
