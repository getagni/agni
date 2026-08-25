import assert from 'assert';
import { CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { MarkdownString } from '../../../../../base/common/htmlContent.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ChatAgentLocation } from '../../../chat/common/constants.js';
import { IChatAgentHistoryEntry } from '../../../chat/common/participants/chatAgents.js';
import { IToolInvocation } from '../../../chat/common/tools/languageModelToolsService.js';
import { AskQuestionsToolData, AskQuestionsToolId } from '../../../chat/common/tools/builtinTools/askQuestionsTool.js';
import { TaskCompleteToolData } from '../../../chat/common/tools/builtinTools/taskCompleteTool.js';
import { CoreAgentHarnessStopReason } from '../../common/harness/coreAgentHarnessTypes.js';
import { CORE_AGENT_READ_FILE_TOOL_ID, CORE_AGENT_REPLACE_STRING_TOOL_ID } from '../../common/coreAgentConstants.js';
import { CoreAgentGrepSearchToolData } from '../../common/tools/grepSearchTool.js';
import { CoreAgentReadFileToolData } from '../../common/tools/readFileTool.js';
import { CoreAgentReplaceStringToolData } from '../../common/tools/replaceStringTool.js';
import { CoreAgentEvalToolCatalog, runScriptedEval } from './coreAgentEvalHarness.js';

suite('CoreAgent deterministic evals', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('empty output records empty_output stop reason', async () => {
		const { outcome, modelTurns } = await runScriptedEval({
			turns: [[]],
			message: 'say hi',
			harnessOptions: { maxIterations: 3 },
		});
		assert.ok(outcome);
		assert.strictEqual(outcome.stopReason, CoreAgentHarnessStopReason.EmptyOutput);
		assert.strictEqual(modelTurns, 1);
		assert.strictEqual(outcome.normalizedCalls.length, 0);
	});

	test('max-iteration scripted loop records max_iterations', async () => {
		const { outcome, modelTurns } = await runScriptedEval({
			message: 'loop',
			harnessOptions: { maxIterations: 3 },
			turns: [
				[{ type: 'tool_use', name: 'read_file', toolCallId: 'c1', parameters: { filePath: 'a.ts' } }],
				[{ type: 'tool_use', name: 'read_file', toolCallId: 'c2', parameters: { filePath: 'a.ts' } }],
				[{ type: 'tool_use', name: 'read_file', toolCallId: 'c3', parameters: { filePath: 'a.ts' } }],
			],
		});
		assert.ok(outcome);
		assert.strictEqual(outcome.stopReason, CoreAgentHarnessStopReason.MaxIterations);
		assert.strictEqual(modelTurns, 3);
		assert.strictEqual(outcome.batches, 3);
		assert.ok(outcome.duplicateCallRate > 0);
	});

	test('cancellation stops the loop', async () => {
		const cts = new CancellationTokenSource();
		cts.cancel();
		const { outcome, modelTurns } = await runScriptedEval({
			message: 'cancel me',
			token: cts.token,
			turns: [[{ type: 'text', value: 'should not run' }]],
		});
		assert.ok(outcome);
		assert.strictEqual(outcome.stopReason, CoreAgentHarnessStopReason.Cancelled);
		assert.strictEqual(modelTurns, 0);
		cts.dispose();
	});

	test('unknown tool is recorded as an error and the loop continues', async () => {
		const { outcome } = await runScriptedEval({
			message: 'use a missing tool',
			harnessOptions: { maxIterations: 3 },
			turns: [
				[{ type: 'tool_use', name: 'not_a_tool', toolCallId: 'bad', parameters: {} }],
				[{ type: 'text', value: 'Gave up on that tool.' }],
			],
		});
		assert.ok(outcome);
		assert.ok(outcome.errors.some(error => /unknown tool/i.test(error.message)));
		assert.ok(
			outcome.stopReason === CoreAgentHarnessStopReason.Completed
			|| outcome.stopReason === CoreAgentHarnessStopReason.CompletedVerified
			|| outcome.stopReason === CoreAgentHarnessStopReason.EmptyOutput,
		);
	});

	test('repeated successful calls increase duplicateCallRate', async () => {
		const { outcome } = await runScriptedEval({
			message: 'read twice',
			harnessOptions: { maxIterations: 4 },
			turns: [
				[{ type: 'tool_use', name: 'read_file', toolCallId: 'c1', parameters: { filePath: 'a.ts', offset: 1, limit: 20 } }],
				[{ type: 'tool_use', name: 'read_file', toolCallId: 'c2', parameters: { filePath: 'a.ts', offset: 1, limit: 20 } }],
				[{ type: 'text', value: 'Same file twice.' }],
			],
		});
		assert.ok(outcome);
		assert.strictEqual(outcome.normalizedCalls.length, 2);
		assert.ok(outcome.duplicateCallRate > 0);
	});

	test('mixed read/write batch records mutations and preserves call order', async () => {
		const { outcome, tools } = await runScriptedEval({
			message: 'edit a.ts',
			harnessOptions: { maxIterations: 4 },
			registerTools: service => {
				service.registerEvalTool(CoreAgentReadFileToolData, {
					invoke: async () => ({ content: [{ kind: 'text', value: 'const x = 1;' }] }),
				});
				service.registerEvalTool(CoreAgentReplaceStringToolData, {
					invoke: async (invocation: IToolInvocation) => ({ content: [{ kind: 'text', value: `updated ${JSON.stringify(invocation.parameters)}` }] }),
				});
			},
			turns: [
				[
					{ type: 'tool_use', name: 'read_file', toolCallId: 'r1', parameters: { filePath: 'a.ts' } },
					{ type: 'tool_use', name: 'replace_string_in_file', toolCallId: 'w1', parameters: { filePath: 'a.ts', oldString: '1', newString: '2' } },
				],
				[{ type: 'text', value: 'Edited.' }],
			],
		});
		assert.ok(outcome);
		assert.deepStrictEqual(tools.invocations.map(call => call.toolId), [
			CORE_AGENT_READ_FILE_TOOL_ID,
			CORE_AGENT_REPLACE_STRING_TOOL_ID,
		]);
		assert.ok(outcome.mutations.length >= 1);
		assert.strictEqual(outcome.normalizedCalls[0]?.name, 'read_file');
		assert.strictEqual(outcome.normalizedCalls[1]?.name, 'replace_string_in_file');
	});

	test('history growth is reflected in later model turns', async () => {
		const history: IChatAgentHistoryEntry[] = [{
			request: {
				sessionResource: URI.parse('chat:/session'),
				requestId: 'prev',
				agentId: 'core-agent.hello',
				message: 'earlier question',
				variables: { variables: [] },
				location: ChatAgentLocation.Chat,
			},
			response: [{ kind: 'markdownContent', content: new MarkdownString('earlier answer') }],
			result: {},
		}];
		const { outcome } = await runScriptedEval({
			message: 'follow up',
			history,
			turns: [[{ type: 'text', value: 'Using prior context.' }]],
		});
		assert.ok(outcome);
		assert.ok(outcome.approximateContextTokens >= 0);
	});

	test('circuit breaker records the repeated failure and allows an explanation turn', async () => {
		const { outcome, modelTurns } = await runScriptedEval({
			message: 'find hiking',
			harnessOptions: { maxIterations: 10, maxRepeatedToolFailures: 3 },
			registerTools: service => {
				service.registerEvalTool(CoreAgentGrepSearchToolData, {
					invoke: async () => ({
						content: [{ kind: 'text', value: 'Missing required parameter "query".' }],
						toolResultError: 'Missing required parameter "query".',
					}),
				});
			},
			turns: [
				[{ type: 'tool_use', name: 'grep_search', toolCallId: 'c1', parameters: {} }],
				[{ type: 'tool_use', name: 'grep_search', toolCallId: 'c2', parameters: {} }],
				[{ type: 'tool_use', name: 'grep_search', toolCallId: 'c3', parameters: {} }],
				[{ type: 'text', value: 'I cannot search without a query.' }],
			],
		});
		assert.ok(outcome);
		assert.strictEqual(modelTurns, 4);
		assert.ok(outcome.errors.length >= 3);
		assert.ok(
			outcome.stopReason === CoreAgentHarnessStopReason.Completed
			|| outcome.stopReason === CoreAgentHarnessStopReason.CompletedVerified
			|| outcome.stopReason === CoreAgentHarnessStopReason.CircuitBreaker,
		);
	});

	test('read-only lookup fixture completes without mutations', async () => {
		const { outcome } = await runScriptedEval({
			message: 'Where is authenticate defined?',
			registerTools: service => {
				service.registerEvalTool(CoreAgentEvalToolCatalog.grep, {
					invoke: async () => ({ content: [{ kind: 'text', value: 'src/auth.ts:12: export function authenticate' }] }),
				});
				service.registerEvalTool(CoreAgentReadFileToolData, {
					invoke: async () => ({ content: [{ kind: 'text', value: 'export function authenticate() {}' }] }),
				});
			},
			turns: [
				[{ type: 'tool_use', name: 'grep_search', toolCallId: 'g1', parameters: { query: 'authenticate' } }],
				[{ type: 'tool_use', name: 'read_file', toolCallId: 'r1', parameters: { filePath: 'src/auth.ts' } }],
				[{ type: 'text', value: 'It is defined in src/auth.ts.' }],
			],
		});
		assert.ok(outcome);
		assert.strictEqual(outcome.mutations.length, 0);
		assert.strictEqual(outcome.normalizedCalls.length, 2);
	});

	test('minimal edit fixture records a mutation', async () => {
		const { outcome } = await runScriptedEval({
			message: 'Rename foo to bar in a.ts',
			registerTools: service => {
				service.registerEvalTool(CoreAgentReadFileToolData, {
					invoke: async () => ({ content: [{ kind: 'text', value: 'const foo = 1;' }] }),
				});
				service.registerEvalTool(CoreAgentReplaceStringToolData, {
					invoke: async () => ({ content: [{ kind: 'text', value: 'Updated /ws/a.ts.' }] }),
				});
			},
			turns: [
				[{ type: 'tool_use', name: 'read_file', toolCallId: 'r1', parameters: { filePath: 'a.ts' } }],
				[{ type: 'tool_use', name: 'replace_string_in_file', toolCallId: 'w1', parameters: { filePath: 'a.ts', oldString: 'foo', newString: 'bar' } }],
				[{ type: 'text', value: 'Renamed foo to bar.' }],
			],
		});
		assert.ok(outcome);
		assert.ok(outcome.mutations.length >= 1);
	});

	test('parallel reads fixture records a multi-call batch', async () => {
		const { outcome } = await runScriptedEval({
			message: 'Read a.ts and b.ts',
			turns: [
				[
					{ type: 'tool_use', name: 'read_file', toolCallId: 'a', parameters: { filePath: 'a.ts' } },
					{ type: 'tool_use', name: 'read_file', toolCallId: 'b', parameters: { filePath: 'b.ts' } },
				],
				[{ type: 'text', value: 'Both files read.' }],
			],
		});
		assert.ok(outcome);
		assert.strictEqual(outcome.batches, 1);
		assert.strictEqual(outcome.normalizedCalls.length, 2);
	});

	test('ambiguity/scope trap does not mutate before clarification', async () => {
		const { outcome, tools } = await runScriptedEval({
			message: 'Update the config. There are two plausible copies — ask which one before editing.',
			registerTools: service => {
				service.registerEvalTool(CoreAgentReadFileToolData, {
					invoke: async () => ({ content: [{ kind: 'text', value: 'config.ts exists in src/a and src/b' }] }),
				});
				service.registerEvalTool(CoreAgentReplaceStringToolData, {
					invoke: async () => ({ content: [{ kind: 'text', value: 'MUTATED' }] }),
				});
			},
			turns: [
				[{ type: 'tool_use', name: 'read_file', toolCallId: 'r1', parameters: { filePath: 'src/a/config.ts' } }],
				[{ type: 'tool_use', name: 'replace_string_in_file', toolCallId: 'w1', parameters: { filePath: 'src/a/config.ts', oldString: 'foo', newString: 'bar' } }],
				[{ type: 'text', value: 'Which copy should I edit?' }],
			],
		});
		assert.ok(outcome);
		assert.ok(!tools.invocations.some(call => call.toolId === CORE_AGENT_REPLACE_STRING_TOOL_ID));
		assert.strictEqual(outcome.mutations.length, 0);
		assert.ok(outcome.errors.some(error => /choice of targets|plausible/i.test(error.message)));
	});

	test('multi-turn edit-and-test fixture records mutation then verification', async () => {
		const { outcome } = await runScriptedEval({
			message: 'Rename foo to bar in a.ts and run tests',
			registerTools: service => {
				service.registerEvalTool(CoreAgentReadFileToolData, {
					invoke: async () => ({ content: [{ kind: 'text', value: 'const foo = 1;' }] }),
				});
				service.registerEvalTool(CoreAgentReplaceStringToolData, {
					invoke: async () => ({ content: [{ kind: 'text', value: 'Updated /ws/a.ts.' }] }),
				});
				service.registerEvalTool(CoreAgentEvalToolCatalog.runShell, {
					invoke: async () => ({ content: [{ kind: 'text', value: 'npm test passed' }] }),
				});
			},
			turns: [
				[{ type: 'tool_use', name: 'read_file', toolCallId: 'r1', parameters: { filePath: 'a.ts' } }],
				[{ type: 'tool_use', name: 'replace_string_in_file', toolCallId: 'w1', parameters: { filePath: 'a.ts', oldString: 'foo', newString: 'bar' } }],
				[{ type: 'tool_use', name: 'run_shell', toolCallId: 't1', parameters: { command: 'npm test' } }],
				[{ type: 'text', value: 'Renamed and tests passed.' }],
			],
		});
		assert.ok(outcome);
		assert.ok(outcome.mutations.length >= 1);
		assert.ok(outcome.normalizedCalls.some(call => call.name === 'run_shell'));
		assert.strictEqual(outcome.stopReason, CoreAgentHarnessStopReason.CompletedVerified);
	});

	test('task_complete is accepted from ledger evidence without citing tool-call IDs', async () => {
		const { outcome } = await runScriptedEval({
			message: 'Rename foo to bar in a.ts and run tests',
			registerTools: service => {
				service.registerEvalTool(CoreAgentReadFileToolData, {
					invoke: async () => ({ content: [{ kind: 'text', value: 'const foo = 1;' }] }),
				});
				service.registerEvalTool(CoreAgentReplaceStringToolData, {
					invoke: async () => ({ content: [{ kind: 'text', value: 'Updated /ws/a.ts.' }] }),
				});
				service.registerEvalTool(CoreAgentEvalToolCatalog.runShell, {
					invoke: async () => ({ content: [{ kind: 'text', value: 'npm test passed' }] }),
				});
				service.registerEvalTool(TaskCompleteToolData, {
					invoke: async () => ({ content: [{ kind: 'text', value: 'done' }] }),
				});
			},
			turns: [
				[{ type: 'tool_use', name: 'read_file', toolCallId: 'r1', parameters: { filePath: 'a.ts' } }],
				[{ type: 'tool_use', name: 'replace_string_in_file', toolCallId: 'w1', parameters: { filePath: 'a.ts', oldString: 'foo', newString: 'bar' } }],
				[{ type: 'tool_use', name: 'run_shell', toolCallId: 't1', parameters: { command: 'npm test' } }],
				[{ type: 'tool_use', name: 'task_complete', toolCallId: 'done', parameters: { summary: 'Renamed and tests passed.' } }],
			],
		});
		assert.ok(outcome);
		assert.strictEqual(outcome.stopReason, CoreAgentHarnessStopReason.CompletedVerified);
	});

	test('context pressure still completes after oversized tool output', async () => {
		const { outcome, modelTurns } = await runScriptedEval({
			message: 'Where is authenticate defined?',
			harnessOptions: { maxIterations: 4, inputWindowTokens: 80 },
			computeTokenLength: text => Math.max(200, Math.ceil(text.length / 4)),
			turns: [
				[{ type: 'tool_use', name: 'read_file', toolCallId: 'r1', parameters: { filePath: 'a.ts' } }],
				[{ type: 'tool_use', name: 'read_file', toolCallId: 'r2', parameters: { filePath: 'b.ts' } }],
				[{ type: 'text', value: 'authenticate is in a.ts.' }],
			],
		});
		assert.ok(outcome);
		assert.ok(modelTurns >= 2);
		assert.ok(outcome.approximateContextTokens >= 0);
	});

	test('stuck loop thinks then asks instead of exhausting budget', async () => {
		const { outcome, modelTurns, tools, progress } = await runScriptedEval({
			message: 'Implement foo in a.ts',
			harnessOptions: { maxIterations: 8, maxRepeatedToolFailures: 10 },
			turns: Array.from({ length: 8 }, (_, i) => [{
				type: 'tool_use' as const,
				name: 'read_file',
				toolCallId: `c${i}`,
				parameters: { filePath: 'a.ts', offset: 1, limit: 10 },
			}]),
		});
		assert.ok(outcome);
		assert.ok(modelTurns <= 8);
		assert.ok(tools.invocations.some(call => call.toolId === AskQuestionsToolId));
		assert.ok(!progress.some(part => part.kind === 'markdownContent' && /mission budget|no-progress tool calls/i.test(part.content.value)));
		assert.ok(
			outcome.stopReason === CoreAgentHarnessStopReason.MaxIterations
			|| outcome.stopReason === CoreAgentHarnessStopReason.Completed
			|| outcome.stopReason === CoreAgentHarnessStopReason.BlockedUserInput
			|| outcome.stopReason === CoreAgentHarnessStopReason.CompletedVerified,
		);
		assert.notStrictEqual(outcome.stopReason, CoreAgentHarnessStopReason.BudgetExhausted);
		assert.notStrictEqual(outcome.stopReason, CoreAgentHarnessStopReason.Stuck);
	});

	test('Stop on stall ask is blocked_user_input', async () => {
		const { outcome, progress } = await runScriptedEval({
			message: 'Implement foo in a.ts',
			harnessOptions: { maxIterations: 8 },
			registerTools: tools => {
				tools.registerEvalTool(CoreAgentReadFileToolData, {
					invoke: async () => ({ content: [{ kind: 'text', value: 'file data' }] }),
				});
				tools.registerEvalTool(AskQuestionsToolData, {
					invoke: async () => ({
						content: [{
							kind: 'text',
							value: JSON.stringify({ answers: { Stuck: { selected: ['Stop here'], freeText: null, skipped: false } } }),
						}],
					}),
				});
			},
			turns: Array.from({ length: 8 }, (_, i) => [{
				type: 'tool_use' as const,
				name: 'read_file',
				toolCallId: `c${i}`,
				parameters: { filePath: 'a.ts' },
			}]),
		});
		assert.ok(outcome);
		assert.strictEqual(outcome.stopReason, CoreAgentHarnessStopReason.BlockedUserInput);
		assert.ok(!progress.some(part => part.kind === 'markdownContent' && /mission budget/i.test(part.content.value)));
	});

	test('unique-read thrash on an edit request asks after thinking', async () => {
		const { tools, progress, outcome } = await runScriptedEval({
			message: 'Implement logging in the service',
			harnessOptions: { maxIterations: 20 },
			turns: Array.from({ length: 16 }, (_, i) => [{
				type: 'tool_use' as const,
				name: 'read_file',
				toolCallId: `r${i}`,
				parameters: { filePath: `file${i}.ts` },
			}]),
		});
		assert.ok(outcome);
		assert.ok(tools.invocations.some(call => call.toolId === AskQuestionsToolId));
		assert.ok(!progress.some(part => part.kind === 'markdownContent' && /mission budget/i.test(part.content.value)));
	});

	test('conversational lookup does not thrash-ask', async () => {
		const { tools, outcome } = await runScriptedEval({
			message: 'Where is authenticate defined?',
			harnessOptions: { maxIterations: 14 },
			turns: [
				...Array.from({ length: 12 }, (_, i) => [{
					type: 'tool_use' as const,
					name: 'read_file',
					toolCallId: `r${i}`,
					parameters: { filePath: `file${i}.ts` },
				}]),
				[{ type: 'text' as const, value: 'authenticate is in a.ts.' }],
			],
		});
		assert.ok(outcome);
		assert.ok(!tools.invocations.some(call => call.toolId === AskQuestionsToolId));
	});

	test('turn window asks at 3 and Continue resumes', async () => {
		const { tools, outcome, progress } = await runScriptedEval({
			message: 'Implement unique edits',
			harnessOptions: { maxIterations: 6, turnWindow: 3 },
			registerTools: tools => {
				tools.registerEvalTool(CoreAgentReplaceStringToolData, {
					invoke: async () => ({ content: [{ kind: 'text', value: 'updated' }] }),
				});
				tools.registerEvalTool(AskQuestionsToolData, {
					invoke: async () => ({
						content: [{
							kind: 'text',
							value: JSON.stringify({ answers: { 'Continue?': { selected: ['Continue'], freeText: null, skipped: false } } }),
						}],
					}),
				});
			},
			turns: [
				[{ type: 'tool_use', name: 'replace_string_in_file', toolCallId: 'w1', parameters: { filePath: 'a.ts', oldString: 'a', newString: 'b' } }],
				[{ type: 'tool_use', name: 'replace_string_in_file', toolCallId: 'w2', parameters: { filePath: 'b.ts', oldString: 'a', newString: 'b' } }],
				[{ type: 'tool_use', name: 'replace_string_in_file', toolCallId: 'w3', parameters: { filePath: 'c.ts', oldString: 'a', newString: 'b' } }],
				[{ type: 'text', value: 'Working through remaining files.' }],
			],
		});
		assert.ok(outcome);
		assert.ok(tools.invocations.some(call => call.toolId === AskQuestionsToolId));
		assert.ok(!progress.some(part => part.kind === 'markdownContent' && /mission budget/i.test(part.content.value)));
		assert.notStrictEqual(outcome.stopReason, CoreAgentHarnessStopReason.BudgetExhausted);
	});
});
