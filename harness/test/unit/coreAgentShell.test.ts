/* Copyright (c) 2026 Agni. Licensed under the GNU Affero General Public License v3.0. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { tmpdir } from 'node:os';
import { existsSync } from 'node:fs';
import { CancellationToken, Resource, type IModelDecisionObservation } from '../../src/contracts.js';
import { CORE_AGENT_RUN_SHELL_TOOL_ID } from '../../src/coreAgentConstants.js';
import { createTools } from '../../src/tools.js';

test('run_shell reports a failed command piped through tail', { skip: process.platform === 'win32' || !existsSync('/bin/bash') }, async () => {
	const priorShell = process.env.SHELL;
	process.env.SHELL = '/bin/bash';
	try {
		const tools = createTools(tmpdir(), false, () => {}, true, false, async () => ({ safe: true, detail: 'test approval' }));
		const result = await tools.invoke({
			callId: 'pipeline-failure',
			toolId: CORE_AGENT_RUN_SHELL_TOOL_ID,
			parameters: { command: 'sh -c "exit 17" | tail -n 1' },
		}, CancellationToken.None);
		assert.equal(result.toolResultError, true);
		assert.match(result.content[0]?.kind === 'text' ? result.content[0].value : '', /Exit code: 17/);
	} finally {
		if (priorShell === undefined) { delete process.env.SHELL; }
		else { process.env.SHELL = priorShell; }
	}
});

test('run_shell asks for permission on unsafe Jev decisions and executes only after exact approval', { skip: process.platform === 'win32' || !existsSync('/bin/bash') }, async () => {
	let approved = false;
	let prompted = '';
	let observation: IModelDecisionObservation | undefined;
	const questions: { question: string; choices: { label: string }[] }[][] = [];
	const tools = createTools(tmpdir(), false, values => questions.push(values), true, false,
		async () => ({ safe: false, detail: 'Jev classified this command as unsafe.' }),
		command => approved && command === 'printf approved',
		(command, detail) => { prompted = `${command}: ${detail}`; });
	const invocation = { callId: 'approval', toolId: CORE_AGENT_RUN_SHELL_TOOL_ID, parameters: { command: 'printf approved' }, context: { sessionResource: Resource.from({ scheme: 'core-agent', path: '/test' }), recordModelDecision: (record: IModelDecisionObservation) => { observation = record; } } };
	const first = await tools.invoke(invocation, CancellationToken.None);
	assert.equal(first.content[0]?.kind === 'text' ? first.content[0].value : '', 'SHELL_APPROVAL_REQUIRED: Stop here and wait for the user.');
	assert.match(prompted, /printf approved.*unsafe/);
	assert.equal(observation?.modelName, 'typesafe/jev-1.14');
	assert.equal(observation?.provider, 'typesafe');
	assert.match(observation?.input ?? '', /printf approved/);
	assert.match(observation?.output ?? '', /unsafe/);
	assert.equal(questions.length, 0); // The callback hands the pending prompt to the session owner.
	approved = true;
	const second = await tools.invoke(invocation, CancellationToken.None);
	assert.match(second.content[0]?.kind === 'text' ? second.content[0].value : '', /approved/);
});

test('run_shell falls back to the chat approval prompt when Jev cannot answer', { skip: process.platform === 'win32' || !existsSync('/bin/bash') }, async () => {
	let prompted = '';
	let observation: IModelDecisionObservation | undefined;
	const tools = createTools(tmpdir(), false, () => {}, true, false,
		async () => { throw new Error('Jev shell safety check timed out after 30s waiting for a decision.'); },
		() => false,
		(command, detail) => { prompted = `${command}: ${detail}`; });
	const result = await tools.invoke({ callId: 'jev-timeout', toolId: CORE_AGENT_RUN_SHELL_TOOL_ID, parameters: { command: 'printf jevdown' }, context: { sessionResource: Resource.from({ scheme: 'core-agent', path: '/test' }), recordModelDecision: (record: IModelDecisionObservation) => { observation = record; } } }, CancellationToken.None);
	assert.equal(result.content[0]?.kind === 'text' ? result.content[0].value : '', 'SHELL_APPROVAL_REQUIRED: Stop here and wait for the user.');
	assert.match(prompted, /printf jevdown.*could not finish its safety review.*timed out/);
	assert.match(observation?.error ?? '', /timed out/);
});
