/* Copyright (c) Microsoft Corporation. Licensed under the MIT License. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { tmpdir } from 'node:os';
import { existsSync } from 'node:fs';
import { CancellationToken } from '../../src/contracts.js';
import { CORE_AGENT_RUN_SHELL_TOOL_ID } from '../../src/coreAgentConstants.js';
import { createTools } from '../../src/tools.js';

test('run_shell reports a failed command piped through tail', { skip: process.platform === 'win32' || !existsSync('/bin/bash') }, async () => {
	const priorShell = process.env.SHELL;
	process.env.SHELL = '/bin/bash';
	try {
		const tools = createTools(tmpdir(), false, () => {});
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
