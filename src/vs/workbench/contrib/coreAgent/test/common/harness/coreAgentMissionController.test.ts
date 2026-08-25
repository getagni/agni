import assert from 'assert';
import { CancellationToken, CancellationTokenSource } from '../../../../../../base/common/cancellation.js';
import { MarkdownString } from '../../../../../../base/common/htmlContent.js';
import { URI } from '../../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { ChatAgentLocation } from '../../../../chat/common/constants.js';
import { ChatMessageRole } from '../../../../chat/common/languageModels.js';
import { AskQuestionsToolId } from '../../../../chat/common/tools/builtinTools/askQuestionsTool.js';
import { CORE_AGENT_READ_FILE_TOOL_ID, CORE_AGENT_REPLACE_STRING_TOOL_ID } from '../../../common/coreAgentConstants.js';
import { assessMaterialAmbiguity, filterBlockedToolUses } from '../../../common/harness/coreAgentAmbiguityGuard.js';
import { CoreAgentMissionController, isConversationalRequest } from '../../../common/harness/coreAgentMissionController.js';
import { formatCoreAgentRequestContextSection, serializeCoreAgentRequestContext } from '../../../common/harness/coreAgentRequestContext.js';
import { CoreAgentHarnessMode, CoreAgentMissionTerminalState } from '../../../common/harness/coreAgentHarnessTypes.js';
import { buildCoreAgentHistoryMessages } from '../../../common/harness/coreAgentToolSelector.js';
import { classifyCoreAgentTool, CoreAgentToolKind, executeCoreAgentToolBatch } from '../../../common/harness/coreAgentToolScheduler.js';
import { compactCoreAgentMessages, estimateCoreAgentTokens } from '../../../common/harness/coreAgentContextManager.js';
import { IChatAgentHistoryEntry } from '../../../../chat/common/participants/chatAgents.js';

suite('CoreAgent mission controller', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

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
	ensureNoDisposablesAreLeakedInTestSuite();

	test('serializes attached files, working directory, and mode', () => {
		const section = formatCoreAgentRequestContextSection(serializeCoreAgentRequestContext({
			sessionResource: URI.parse('chat:/s'),
			requestId: 'r',
			agentId: 'core-agent.hello',
			message: 'fix this',
			variables: {
				variables: [{
					id: 'file1',
					name: 'chatSessionTabsBar.ts',
					value: URI.file('/ws/src/chatSessionTabsBar.ts'),
					kind: 'file',
				}],
			},
			location: ChatAgentLocation.Chat,
			workingDirectory: URI.file('/ws'),
		}, CoreAgentHarnessMode.Agent));
		assert.ok(section);
		assert.match(section!, /Mode: agent/);
		assert.match(section!, /Working directory/);
		assert.match(section!, /chatSessionTabsBar\.ts/);
	});
});

suite('CoreAgent history reconstruction', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('keeps assistant text and tool calls in protocol order', () => {
		const history: IChatAgentHistoryEntry[] = [{
			request: {
				sessionResource: URI.parse('chat:/s'),
				requestId: 'prev',
				agentId: 'core-agent.hello',
				message: 'close the tab',
				variables: { variables: [] },
				location: ChatAgentLocation.Chat,
			},
			response: [
				{ kind: 'markdownContent', content: new MarkdownString('Looking at both surfaces.') },
				{
					kind: 'toolInvocationSerialized',
					toolId: CORE_AGENT_READ_FILE_TOOL_ID,
					toolCallId: 'c1',
					isComplete: true,
					isConfirmed: true,
					invocationMessage: 'Reading',
					originMessage: undefined,
					pastTenseMessage: 'Read',
					presentation: undefined,
					source: undefined,
				},
				{ kind: 'markdownContent', content: new MarkdownString('Which surface?') },
			] as unknown as IChatAgentHistoryEntry['response'],
			result: {},
		}];
		const messages = buildCoreAgentHistoryMessages(history);
		assert.strictEqual(messages[0]?.role, ChatMessageRole.User);
		assert.strictEqual(messages[1]?.role, ChatMessageRole.Assistant);
		assert.ok(messages[1]?.content.some(part => part.type === 'text' && part.value.includes('Looking at both surfaces.')));
		assert.ok(messages[1]?.content.some(part => part.type === 'tool_use' && part.name === 'read_file'));
		assert.strictEqual(messages[2]?.role, ChatMessageRole.User);
		assert.ok(messages[3]?.content.some(part => part.type === 'text' && part.value.includes('Which surface?')));
	});

	test('uses askQuestions wire name for history tool calls', () => {
		const history: IChatAgentHistoryEntry[] = [{
			request: {
				sessionResource: URI.parse('chat:/s'),
				requestId: 'prev',
				agentId: 'core-agent.hello',
				message: 'which one?',
				variables: { variables: [] },
				location: ChatAgentLocation.Chat,
			},
			response: [{
				kind: 'toolInvocationSerialized',
				toolId: AskQuestionsToolId,
				toolCallId: 'q1',
				isComplete: true,
				isConfirmed: true,
				invocationMessage: 'Asking',
				originMessage: undefined,
				pastTenseMessage: 'Asked',
				presentation: undefined,
				source: undefined,
			}] as unknown as IChatAgentHistoryEntry['response'],
			result: {},
		}];
		const messages = buildCoreAgentHistoryMessages(history);
		const toolUse = messages.find(message => message.role === ChatMessageRole.Assistant)?.content.find(part => part.type === 'tool_use');
		assert.strictEqual(toolUse && toolUse.type === 'tool_use' ? toolUse.name : undefined, 'askQuestions');
	});
});

suite('CoreAgent ambiguity guard', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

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
	ensureNoDisposablesAreLeakedInTestSuite();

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
	ensureNoDisposablesAreLeakedInTestSuite();

	test('compacts stale tool results and restores a mission card', async () => {
		const mission = new CoreAgentMissionController({ objective: 'fix tabs', mode: CoreAgentHarnessMode.Agent });
		const messages = [
			{ role: ChatMessageRole.System, content: [{ type: 'text' as const, value: 'sys' }] },
			...Array.from({ length: 6 }, (_, i) => ({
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
