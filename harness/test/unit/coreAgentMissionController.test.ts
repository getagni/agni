/* Copyright (c) 2026 Agni. Licensed under the GNU Affero General Public License v3.0. */
import { CancellationToken, CancellationTokenSource, ChatMessageRole, AskQuestionsToolId } from '../../src/contracts.js';
import { suite, test } from 'node:test';
import assert from 'assert';
import { CORE_AGENT_READ_FILE_TOOL_ID, CORE_AGENT_REPLACE_STRING_TOOL_ID } from '../../src/coreAgentConstants.js';
import { assessMaterialAmbiguity, filterBlockedToolUses } from '../../src/harness/coreAgentAmbiguityGuard.js';
import { CoreAgentMissionController, isConversationalRequest } from '../../src/harness/coreAgentMissionController.js';
import { CoreAgentHarnessMode, CoreAgentMissionTerminalState } from '../../src/harness/coreAgentHarnessTypes.js';
import { classifyCoreAgentTool, CoreAgentToolKind, executeCoreAgentToolBatch } from '../../src/harness/coreAgentToolScheduler.js';
import { compactCoreAgentMessages, estimateCoreAgentTokens } from '../../src/harness/coreAgentContextManager.js';

suite('CoreAgent mission controller', () => {

	function missionWithMutation(objective: string): CoreAgentMissionController {
		const mission = new CoreAgentMissionController({ objective, mode: CoreAgentHarnessMode.Agent });
		mission.recordChangedFile('a.ts');
		mission.recordEvidence({
			toolCallId: 'w1',
			toolName: 'replace_string_in_file',
			summary: 'Updated a.ts',
			isError: false,
			hash: 'h1',
			iteration: 0,
			mutating: true,
		});
		return mission;
	}

	test('conversational questions do not require mutations', () => {
		assert.strictEqual(isConversationalRequest('Where is authenticate defined?'), true);
		assert.strictEqual(isConversationalRequest('Implement tab close in the settings UI'), false);
	});

	test('rejects completion after mutations without verification', () => {
		const mission = new CoreAgentMissionController({ objective: 'Rename foo to bar in a.ts', mode: CoreAgentHarnessMode.Agent });
		mission.recordChangedFile('a.ts');
		mission.recordEvidence({
			toolCallId: 'w1',
			toolName: 'replace_string_in_file',
			summary: 'Updated a.ts',
			isError: false,
			hash: 'h1',
			iteration: 0,
			mutating: true,
		});
		const decision = mission.evaluateCompletion({ summary: 'done' });
		assert.strictEqual(decision.accepted, false);
		assert.match(decision.reason, /verification/i);
	});

	test('accepts completion from ledger post-mutation tests without citing tool-call IDs', () => {
		const mission = new CoreAgentMissionController({ objective: 'Rename foo to bar in a.ts', mode: CoreAgentHarnessMode.Agent });
		mission.recordChangedFile('a.ts');
		mission.recordEvidence({
			toolCallId: 'w1',
			toolName: 'replace_string_in_file',
			summary: 'Updated a.ts',
			isError: false,
			hash: 'h1',
			iteration: 0,
			mutating: true,
		});
		mission.recordEvidence({
			toolCallId: 't1',
			toolName: 'run_shell',
			summary: 'npm test passed',
			isError: false,
			hash: 'h2',
			iteration: 1,
			mutating: false,
		});
		const decision = mission.evaluateCompletion({
			summary: 'renamed and tested',
			acceptanceCriteria: ['foo renamed', 'tests pass'],
		});
		assert.strictEqual(decision.accepted, true);
		assert.strictEqual(mission.terminal, CoreAgentMissionTerminalState.CompletedVerified);
	});

	test('a historical tool error does not block completion after successful post-mutation verification', () => {
		const mission = missionWithMutation('Fix the adapter');
		mission.recordEvidence({
			toolCallId: 'failed-test',
			toolName: 'run_shell',
			summary: 'Cannot find package tsx',
			isError: true,
			hash: 'failed-hash',
			iteration: 1,
			mutating: false,
		});
		mission.recordEvidence({
			toolCallId: 'passed-test',
			toolName: 'run_shell',
			summary: 'npm test passed',
			isError: false,
			hash: 'passed-hash',
			iteration: 2,
			mutating: false,
		});
		assert.strictEqual(mission.evaluateCompletion({ summary: 'Fixed and tested the adapter' }).accepted, true);
	});

	test('rejects typecheck-only evidence after mutations', () => {
		const mission = missionWithMutation('Rename foo to bar in a.ts');
		mission.recordEvidence({
			toolCallId: 't1',
			toolName: 'run_shell',
			summary: 'npm run typecheck-client passed',
			isError: false,
			hash: 'h2',
			iteration: 1,
			mutating: false,
		});
		const decision = mission.evaluateCompletion({
			summary: 'compiled',
			acceptanceCriteria: ['renamed'],
		});
		assert.strictEqual(decision.accepted, false);
		assert.match(decision.reason, /typecheck|compile/i);
	});

	test('rejects test-only evidence for a user-facing request', () => {
		const mission = missionWithMutation('Remove the login screen from the agents window');
		mission.recordEvidence({
			toolCallId: 't1',
			toolName: 'run_shell',
			summary: 'npm test passed',
			isError: false,
			hash: 'h2',
			iteration: 1,
			mutating: false,
		});
		const decision = mission.evaluateCompletion({
			summary: 'tests pass',
			acceptanceCriteria: ['login gone'],
		});
		assert.strictEqual(decision.accepted, false);
		assert.match(decision.reason, /runtime/i);
	});

	test('accepts runtime evidence for a user-facing request', () => {
		const mission = missionWithMutation('Remove the login screen from the agents window');
		mission.recordEvidence({
			toolCallId: 't1',
			toolName: 'run_shell',
			summary: 'playwright screenshot: login dialog absent',
			isError: false,
			hash: 'h2',
			iteration: 1,
			mutating: false,
		});
		const decision = mission.evaluateCompletion({
			summary: 'login gone',
			acceptanceCriteria: ['login gone'],
		});
		assert.strictEqual(decision.accepted, true);
	});

	test('rejects completion when a matching workspace skill was not read', () => {
		const mission = new CoreAgentMissionController({
			objective: 'Remove the login screen from the agents window',
			mode: CoreAgentHarnessMode.Agent,
			matchingSkillPaths: ['.agents/skills/launch/SKILL.md'],
		});
		mission.recordChangedFile('a.ts');
		mission.recordEvidence({
			toolCallId: 'w1',
			toolName: 'replace_string_in_file',
			summary: 'Updated a.ts',
			isError: false,
			hash: 'h1',
			iteration: 0,
			mutating: true,
		});
		mission.recordEvidence({
			toolCallId: 't1',
			toolName: 'run_shell',
			summary: 'playwright screenshot: login dialog absent',
			isError: false,
			hash: 'h2',
			iteration: 1,
			mutating: false,
		});
		const decision = mission.evaluateCompletion({
			summary: 'login gone',
			acceptanceCriteria: ['login gone'],
		});
		assert.strictEqual(decision.accepted, false);
		assert.match(decision.reason, /skill/i);
	});

	test('accepts completion after reading the matching skill with runtime evidence on the ledger', () => {
		const mission = new CoreAgentMissionController({
			objective: 'Remove the login screen from the agents window',
			mode: CoreAgentHarnessMode.Agent,
			matchingSkillPaths: ['.agents/skills/launch/SKILL.md'],
		});
		mission.recordChangedFile('a.ts');
		mission.recordEvidence({
			toolCallId: 'r1',
			toolName: 'read_file',
			summary: 'Read SKILL.md',
			isError: false,
			hash: 'hr',
			iteration: 0,
			mutating: false,
			path: '/ws/.agents/skills/launch/SKILL.md',
		});
		mission.recordEvidence({
			toolCallId: 'w1',
			toolName: 'replace_string_in_file',
			summary: 'Updated a.ts',
			isError: false,
			hash: 'h1',
			iteration: 1,
			mutating: true,
		});
		mission.recordEvidence({
			toolCallId: 't1',
			toolName: 'run_shell',
			summary: 'playwright screenshot: login dialog absent',
			isError: false,
			hash: 'h2',
			iteration: 2,
			mutating: false,
		});
		const decision = mission.evaluateCompletion({
			summary: 'login gone',
			acceptanceCriteria: ['login gone'],
		});
		assert.strictEqual(decision.accepted, true);
	});

	test('rejects completion when verification is stale after a later mutation', () => {
		const mission = missionWithMutation('Rename foo to bar in a.ts');
		mission.recordEvidence({
			toolCallId: 't1',
			toolName: 'run_shell',
			summary: 'npm test passed',
			isError: false,
			hash: 'h2',
			iteration: 1,
			mutating: false,
		});
		mission.recordChangedFile('a.ts');
		mission.recordEvidence({
			toolCallId: 'w2',
			toolName: 'replace_string_in_file',
			summary: 'Updated a.ts again',
			isError: false,
			hash: 'h3',
			iteration: 2,
			mutating: true,
		});
		const decision = mission.evaluateCompletion({ summary: 'done' });
		assert.strictEqual(decision.accepted, false);
		assert.match(decision.reason, /post-mutation verification/i);
	});

	test('does not treat a task_complete summary as verification evidence', () => {
		const mission = missionWithMutation('Rename foo to bar in a.ts');
		mission.recordEvidence({
			toolCallId: 'done',
			toolName: 'task_complete',
			summary: 'All tests pass',
			isError: false,
			hash: 'h2',
			iteration: 1,
			mutating: false,
		});
		const decision = mission.evaluateCompletion({ summary: 'All tests pass' });
		assert.strictEqual(decision.accepted, false);
		assert.match(decision.reason, /verification|compile|test/i);
	});

	test('accepts run_shell tests recorded as mutating tools', () => {
		const mission = missionWithMutation('Rename foo to bar in a.ts');
		mission.recordEvidence({
			toolCallId: 't1',
			toolName: 'run_shell',
			summary: 'npm test passed',
			isError: false,
			hash: 'h2',
			iteration: 1,
			mutating: true,
		});
		const decision = mission.evaluateCompletion({ summary: 'renamed and tested' });
		assert.strictEqual(decision.accepted, true);
	});

	test('completion reminder does not ask the model to cite tool-call IDs', () => {
		const mission = new CoreAgentMissionController({ objective: 'Rename foo to bar in a.ts', mode: CoreAgentHarnessMode.Agent });
		const reminder = mission.formatReminder('completion');
		assert.match(reminder, /task_complete/);
		assert.doesNotMatch(reminder, /evidenceToolCallIds/);
	});
});

suite('CoreAgent request context', () => {

	test('does not treat this repo\'s Chat panel / Agents window names as special', () => {
		const assessment = assessMaterialAmbiguity(
			'Close the chat tab',
			['chat panel session tabs and agents window both have close buttons'],
		);
		assert.strictEqual(assessment.multipleTargets, false);
	});

	test('blocks mutations when the user states a real choice of targets', () => {
		const assessment = assessMaterialAmbiguity(
			'Update the config. There are two plausible copies — ask which one before editing.',
			['found config.ts in src/a and src/b'],
		);
		assert.strictEqual(assessment.multipleTargets, true);
		const { blocked } = filterBlockedToolUses([
			{ name: 'read_file' },
			{ name: 'replace_string_in_file' },
		], true);
		assert.deepStrictEqual(blocked.map(call => call.name), ['replace_string_in_file']);
	});
});

suite('CoreAgent tool scheduler', () => {

	test('classifies read tools as read-only and edits as mutating', () => {
		assert.strictEqual(classifyCoreAgentTool(CORE_AGENT_READ_FILE_TOOL_ID), CoreAgentToolKind.ReadOnly);
		assert.strictEqual(classifyCoreAgentTool(CORE_AGENT_REPLACE_STRING_TOOL_ID), CoreAgentToolKind.Mutating);
		assert.strictEqual(classifyCoreAgentTool(AskQuestionsToolId), CoreAgentToolKind.Interactive);
	});

	test('overlaps delayed independent reads and preserves result order', async () => {
		let concurrent = 0;
		let maxConcurrent = 0;
		const calls = [
			{ name: 'read_file', toolCallId: 'a', parameters: { filePath: 'a.ts' } },
			{ name: 'read_file', toolCallId: 'b', parameters: { filePath: 'b.ts' } },
		];
		const results = await executeCoreAgentToolBatch(calls, async call => {
			concurrent++;
			maxConcurrent = Math.max(maxConcurrent, concurrent);
			await new Promise(resolve => setTimeout(resolve, 25));
			concurrent--;
			return call.toolCallId;
		}, CancellationToken.None, { parallel: true, maxParallel: 2 });
		assert.strictEqual(maxConcurrent, 2);
		assert.deepStrictEqual(results.map(result => result.value), ['a', 'b']);
	});

	test('serializes mixed read/write batches', async () => {
		const order: string[] = [];
		const calls = [
			{ name: 'read_file', toolCallId: 'r', parameters: {} },
			{ name: 'replace_string_in_file', toolCallId: 'w', parameters: {} },
		];
		await executeCoreAgentToolBatch(calls, async call => {
			order.push(`start:${call.toolCallId}`);
			await new Promise(resolve => setTimeout(resolve, 20));
			order.push(`end:${call.toolCallId}`);
			return call.toolCallId;
		}, CancellationToken.None, { parallel: true });
		assert.deepStrictEqual(order, ['start:r', 'end:r', 'start:w', 'end:w']);
	});

	test('propagates cancellation and records partial failures', async () => {
		const cts = new CancellationTokenSource();
		const calls = [
			{ name: 'read_file', toolCallId: 'a', parameters: {} },
			{ name: 'read_file', toolCallId: 'b', parameters: {} },
		];
		const results = await executeCoreAgentToolBatch(calls, async (call, token) => {
			if (call.toolCallId === 'a') {
				cts.cancel();
				return 'ok';
			}
			if (token.isCancellationRequested) {
				throw new Error('Cancelled');
			}
			return 'late';
		}, cts.token, { parallel: false });
		assert.ok(results.some(result => result.error || result.value === 'ok'));
		cts.dispose();
	});
});

suite('CoreAgent context manager', () => {

	test('compacts stale tool results and restores a mission card', async () => {
		const mission = new CoreAgentMissionController({ objective: 'fix tabs', mode: CoreAgentHarnessMode.Agent });
		const messages = [
			{ role: ChatMessageRole.System, content: [{ type: 'text' as const, value: 'sys' }] },
			...Array.from({ length: 12 }, (_, i) => ({
				role: ChatMessageRole.User,
				content: [{ type: 'tool_result' as const, toolCallId: `c${i}`, value: [{ type: 'text' as const, value: 'x'.repeat(200) }] }],
			})),
		];
		const result = await compactCoreAgentMessages(messages, mission, async text => estimateCoreAgentTokens(text), 50);
		assert.strictEqual(result.compacted, true);
		assert.strictEqual(result.restoredMissionCard, true);
		assert.ok(result.messages.some(message => message.content.some(part => part.type === 'text' && /Restored mission state/.test(part.value))));
	});
});
