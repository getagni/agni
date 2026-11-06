/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Agni. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0. See LICENSE.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import { suite, test } from 'node:test';
import assert from 'assert';
import { CORE_AGENT_GREP_SEARCH_TOOL_ID } from '../../src/coreAgentConstants.js';
import { createTools } from '../../src/tools.js';

suite('CoreAgent grep_search ripgrep fallback', () => {
	test('ENOENT for missing rg yields actionable error mentioning run_shell/grep', async () => {
		const savedPath = process.env.PATH;
		// Force rg to be unresolvable, but keep /bin for any shell fallback the harness might use.
		process.env.PATH = '';
		try {
			const { tools, invoke } = createTools(process.cwd(), true, () => {});
			const grep = tools.find(t => t.id === CORE_AGENT_GREP_SEARCH_TOOL_ID)!;
			const token = { isCancellationRequested: false, onCancellationRequested: () => ({ dispose() {} }) };
			await assert.rejects(
				() => invoke({ toolId: grep.id, parameters: { query: 'anything', path: '.' } } as never, token as never),
				(error: Error) => /ripgrep.*not installed/.test(error.message) && /run_shell/.test(error.message),
			);
		} finally {
			process.env.PATH = savedPath;
		}
	});
});
