/* Copyright (c) 2026 Agni. Licensed under the GNU Affero General Public License v3.0. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { CancellationToken } from '../../src/contracts.js';
import { CORE_AGENT_REPLACE_STRING_TOOL_ID } from '../../src/coreAgentConstants.js';
import { createTools } from '../../src/tools.js';

test('replace_string_in_file reports a unique indentation mismatch without changing the file', async () => {
	const cwd = await mkdtemp(join(tmpdir(), 'core-agent-edit-'));
	try {
		const path = join(cwd, 'example.ts');
		await writeFile(path, '\t\t\t\tcase AskQuestionsToolId:\n\t\t\t\t\temit(question);\n');
		const editor = createTools(cwd, false, () => {});
		await assert.rejects(editor.invoke({
			callId: 'edit-1', toolId: CORE_AGENT_REPLACE_STRING_TOOL_ID,
			parameters: { filePath: path, oldString: '\t\t\tcase AskQuestionsToolId:\n\t\t\t\temit(question);', newString: 'changed' },
		}, CancellationToken.None), /Line 1 differs in leading whitespace: supplied 3 tabs and 0 spaces, file has 4 tabs and 0 spaces/);
		assert.equal(await readFile(path, 'utf8'), '\t\t\t\tcase AskQuestionsToolId:\n\t\t\t\t\temit(question);\n');
	} finally { await rm(cwd, { recursive: true, force: true }); }
});

test('replace_string_in_file distinguishes duplicate matches', async () => {
	const cwd = await mkdtemp(join(tmpdir(), 'core-agent-edit-'));
	try {
		const path = join(cwd, 'example.ts');
		await writeFile(path, 'same\nsame\n');
		const editor = createTools(cwd, false, () => {});
		await assert.rejects(editor.invoke({
			callId: 'edit-2', toolId: CORE_AGENT_REPLACE_STRING_TOOL_ID,
			parameters: { filePath: path, oldString: 'same', newString: 'changed' },
		}, CancellationToken.None), /oldString matches 2 times/);
	} finally { await rm(cwd, { recursive: true, force: true }); }
});
