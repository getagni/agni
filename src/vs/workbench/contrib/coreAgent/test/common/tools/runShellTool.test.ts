/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Codicon } from '../../../../../../base/common/codicons.js';
import { CancellationToken } from '../../../../../../base/common/cancellation.js';
import { URI } from '../../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { ITerminalSandboxService } from '../../../../../../platform/sandbox/common/terminalSandboxService.js';
import { AgentSandboxSettingId } from '../../../../../../platform/sandbox/common/settings.js';
import { IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { IWorkspaceContextService } from '../../../../../../platform/workspace/common/workspace.js';
import { IToolInvocation, IToolResultTextPart } from '../../../../chat/common/tools/languageModelToolsService.js';
import { ICoreAgentRunShellService } from '../../../common/coreAgentRunShellService.js';
import { CORE_AGENT_SHELL_DEFAULT_TIMEOUT_MS, CORE_AGENT_SHELL_MAX_TIMEOUT_MS } from '../../../common/coreAgentConstants.js';
import { formatRunShellResultForModel, parseTimeoutMs } from '../../../common/tools/runShellOutput.js';
import { CoreAgentRunShellTool, CoreAgentRunShellToolData, parseRunShellParams } from '../../../common/tools/runShellTool.js';

function getTextContent(result: { content: readonly { kind: string; value?: unknown }[]; toolResultError?: string }): string {
	const part = result.content.find((p): p is IToolResultTextPart => p.kind === 'text');
	return part?.value ?? result.toolResultError ?? '';
}

suite('CoreAgent runShellOutput', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('parseTimeoutMs uses default when invalid', () => {
		assert.strictEqual(parseTimeoutMs(undefined, CORE_AGENT_SHELL_DEFAULT_TIMEOUT_MS, CORE_AGENT_SHELL_MAX_TIMEOUT_MS), CORE_AGENT_SHELL_DEFAULT_TIMEOUT_MS);
		assert.strictEqual(parseTimeoutMs(-1, CORE_AGENT_SHELL_DEFAULT_TIMEOUT_MS, CORE_AGENT_SHELL_MAX_TIMEOUT_MS), CORE_AGENT_SHELL_DEFAULT_TIMEOUT_MS);
	});

	test('parseTimeoutMs caps at max', () => {
		assert.strictEqual(parseTimeoutMs(CORE_AGENT_SHELL_MAX_TIMEOUT_MS + 1, CORE_AGENT_SHELL_DEFAULT_TIMEOUT_MS, CORE_AGENT_SHELL_MAX_TIMEOUT_MS), CORE_AGENT_SHELL_MAX_TIMEOUT_MS);
	});

	test('formatRunShellResultForModel includes stdout stderr and exit code', () => {
		const text = formatRunShellResultForModel('hello', 'warn', 0, false);
		assert.match(text, /hello/);
		assert.match(text, /warn/);
		assert.match(text, /Exit code: 0/);
	});

	test('formatRunShellResultForModel notes timeout', () => {
		const text = formatRunShellResultForModel('', '', 1, true);
		assert.match(text, /timed out/i);
	});
});

suite('CoreAgent runShellTool', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('tool data is visible in chat with collapsible input/output', () => {
		assert.strictEqual(CoreAgentRunShellToolData.alwaysDisplayInputOutput, true);
		assert.strictEqual(CoreAgentRunShellToolData.toolReferenceName, 'run_shell');
		assert.strictEqual(CoreAgentRunShellToolData.icon, Codicon.terminalSecure);
	});

	suite('parseRunShellParams', () => {
		test('parses required command', () => {
			const parsed = parseRunShellParams({ command: 'npm test' });
			assert.strictEqual(parsed.ok, true);
			if (parsed.ok) {
				assert.strictEqual(parsed.command, 'npm test');
				assert.strictEqual(parsed.timeoutMs, CORE_AGENT_SHELL_DEFAULT_TIMEOUT_MS);
			}
		});

		test('accepts nested input.command', () => {
			const parsed = parseRunShellParams({ input: { command: 'git status' } });
			assert.strictEqual(parsed.ok, true);
			if (parsed.ok) {
				assert.strictEqual(parsed.command, 'git status');
			}
		});

		test('accepts workingDirectory and custom timeout', () => {
			const parsed = parseRunShellParams({ command: 'npm test', workingDirectory: 'packages/app', timeoutMs: 30_000 });
			assert.strictEqual(parsed.ok, true);
			if (parsed.ok) {
				assert.strictEqual(parsed.workingDirectory, 'packages/app');
				assert.strictEqual(parsed.timeoutMs, 30_000);
			}
		});

		test('rejects empty parameters', () => {
			const parsed = parseRunShellParams({});
			assert.strictEqual(parsed.ok, false);
			if (!parsed.ok) {
				assert.match(parsed.error, /command/i);
			}
		});
	});

	suite('invoke', () => {
		const workspaceFolder = URI.file('/workspace');
		const workspaceService = {
			getWorkspace: () => ({ folders: [{ name: 'workspace', uri: workspaceFolder }] }),
		} as unknown as IWorkspaceContextService;

		function createConfigService(values: Partial<Record<AgentSandboxSettingId, boolean>> = {}): IConfigurationService {
			return {
				getValue: <T>(key: string) => (values as Record<string, T | undefined>)[key as AgentSandboxSettingId] as T | undefined,
				onDidChangeConfiguration: () => ({ dispose: () => { } }),
				update: async () => undefined,
				inspect: () => undefined,
				reloadConfiguration: async () => undefined,
				getConfigurationData: () => null,
			} as unknown as IConfigurationService;
		}

		test('executes wrapped command when sandbox is enabled', async () => {
			let executedCwd = '';
			let executedCommand = '';
			const runShellService = {
				execute: async (args: { commandLine: string; cwd: string; timeoutMs: number }) => {
					executedCommand = args.commandLine;
					executedCwd = args.cwd;
					return { exitCode: 0, stdout: 'done', stderr: '', timedOut: false };
				},
			} as unknown as ICoreAgentRunShellService;

			const sandboxService = {
				checkForSandboxingPrereqs: async () => ({ enabled: true, sandboxConfigPath: '/tmp/sandbox.json', failedCheck: undefined }),
				wrapCommand: async (command: string) => ({ command: `sandbox:${command}`, isSandboxWrapped: true }),
			} as unknown as ITerminalSandboxService;

			const tool = new CoreAgentRunShellTool(runShellService, sandboxService, workspaceService, createConfigService());
			const invocation: IToolInvocation = {
				callId: '1',
				toolId: CoreAgentRunShellToolData.id,
				parameters: { command: 'echo hi' },
				context: { sessionResource: URI.parse('chat:/session'), workingDirectory: URI.file('/session/subfolder') },
			};

			const result = await tool.invoke(invocation, async () => 0, { report: () => { } }, CancellationToken.None);
			assert.strictEqual(executedCommand, 'sandbox:echo hi');
			assert.strictEqual(executedCwd, workspaceFolder.fsPath);
			assert.match(getTextContent(result as { content: readonly { kind: string; value?: unknown }[]; toolResultError?: string }), /done/);
		});

		test('parses requestUnsandboxedExecution and requestAllowNetwork params', () => {
			const parsed = parseRunShellParams({ command: 'npm test', requestUnsandboxedExecution: true, requestUnsandboxedExecutionReason: 'needs fs', requestAllowNetwork: true, requestAllowNetworkReason: 'needs net' });
			assert.strictEqual(parsed.ok, true);
			if (parsed.ok) {
				assert.strictEqual(parsed.requestUnsandboxedExecution, true);
				assert.strictEqual(parsed.requestUnsandboxedExecutionReason, 'needs fs');
				assert.strictEqual(parsed.requestAllowNetwork, true);
				assert.strictEqual(parsed.requestAllowNetworkReason, 'needs net');
			}
		});
	});

	suite('prepareToolInvocation', () => {
		const workspaceFolder = URI.file('/workspace');
		const workspaceService = {
			getWorkspace: () => ({ folders: [{ name: 'workspace', uri: workspaceFolder }] }),
		} as unknown as IWorkspaceContextService;

		function createConfigService(values: Partial<Record<AgentSandboxSettingId, boolean>> = {}): IConfigurationService {
			return {
				getValue: <T>(key: string) => (values as Record<string, T | undefined>)[key as AgentSandboxSettingId] as T | undefined,
				onDidChangeConfiguration: () => ({ dispose: () => { } }),
				update: async () => undefined,
				inspect: () => undefined,
				reloadConfiguration: async () => undefined,
				getConfigurationData: () => null,
			} as unknown as IConfigurationService;
		}

		test('no confirmation when sandbox wraps without a block', async () => {
			const sandboxService = {
				checkForSandboxingPrereqs: async () => ({ enabled: true, sandboxConfigPath: '/tmp/sandbox.json', failedCheck: undefined }),
				wrapCommand: async (command: string) => ({ command: `sandbox:${command}`, isSandboxWrapped: true }),
			} as unknown as ITerminalSandboxService;

			const tool = new CoreAgentRunShellTool(
				{} as unknown as ICoreAgentRunShellService,
				sandboxService,
				workspaceService,
				createConfigService(),
			);
			const prepared = await tool.prepareToolInvocation(
				{ parameters: { command: 'echo hi' }, toolCallId: '1', chatSessionResource: undefined, workingDirectory: workspaceFolder },
				CancellationToken.None,
			);
			assert.strictEqual(prepared?.confirmationMessages, undefined);
		});

		test('surfaces allow-network confirmation when sandbox blocks network', async () => {
			const sandboxService = {
				checkForSandboxingPrereqs: async () => ({ enabled: true, sandboxConfigPath: '/tmp/sandbox.json', failedCheck: undefined }),
				wrapCommand: async () => ({ command: 'blocked', isSandboxWrapped: false, requiresAllowNetworkConfirmation: true, blockedDomains: ['example.com'] }),
			} as unknown as ITerminalSandboxService;

			const tool = new CoreAgentRunShellTool(
				{} as unknown as ICoreAgentRunShellService,
				sandboxService,
				workspaceService,
				createConfigService({ [AgentSandboxSettingId.AgentSandboxRetryWithAllowNetworkRequests]: true }),
			);
			const prepared = await tool.prepareToolInvocation(
				{ parameters: { command: 'curl example.com' }, toolCallId: '1', chatSessionResource: undefined, workingDirectory: workspaceFolder },
				CancellationToken.None,
			);
			assert.ok(prepared?.confirmationMessages, 'expected a confirmation prompt');
			const title = prepared!.confirmationMessages!.title;
			assert.match(typeof title === 'string' ? title : title?.value ?? '', /network/i);
		});
	});

	suite('invoke sandbox approval', () => {
		const workspaceFolder = URI.file('/workspace');
		const workspaceService = {
			getWorkspace: () => ({ folders: [{ name: 'workspace', uri: workspaceFolder }] }),
		} as unknown as IWorkspaceContextService;

		function createConfigService(values: Partial<Record<AgentSandboxSettingId, boolean>> = {}): IConfigurationService {
			return {
				getValue: <T>(key: string) => (values as Record<string, T | undefined>)[key as AgentSandboxSettingId] as T | undefined,
				onDidChangeConfiguration: () => ({ dispose: () => { } }),
				update: async () => undefined,
				inspect: () => undefined,
				reloadConfiguration: async () => undefined,
				getConfigurationData: () => null,
			} as unknown as IConfigurationService;
		}

		test('re-wraps with allow-network after model request when setting enabled', async () => {
			let lastAllowNetwork = false;
			const runShellService = {
				execute: async () => ({ exitCode: 0, stdout: 'ok', stderr: '', timedOut: false }),
			} as unknown as ICoreAgentRunShellService;
			const sandboxService = {
				checkForSandboxingPrereqs: async () => ({ enabled: true, sandboxConfigPath: '/tmp/sandbox.json', failedCheck: undefined }),
				wrapCommand: async (_command: string, _unsandboxed?: boolean, _shell?: string, _cwd?: URI, _details?: unknown, requestAllowNetwork?: boolean) => {
					lastAllowNetwork = requestAllowNetwork === true;
					return { command: `net:${_command}`, isSandboxWrapped: true };
				},
			} as unknown as ITerminalSandboxService;

			const tool = new CoreAgentRunShellTool(
				runShellService,
				sandboxService,
				workspaceService,
				createConfigService({ [AgentSandboxSettingId.AgentSandboxRetryWithAllowNetworkRequests]: true }),
			);
			const invocation: IToolInvocation = {
				callId: '1',
				toolId: CoreAgentRunShellToolData.id,
				parameters: { command: 'curl example.com', requestAllowNetwork: true, requestAllowNetworkReason: 'fetch data' },
				context: { sessionResource: URI.parse('chat:/session'), workingDirectory: workspaceFolder },
			};
			const result = await tool.invoke(invocation, async () => 0, { report: () => { } }, CancellationToken.None);
			assert.strictEqual(lastAllowNetwork, true);
			assert.match(getTextContent(result as { content: readonly { kind: string; value?: unknown }[]; toolResultError?: string }), /ok/);
		});
	});
});
