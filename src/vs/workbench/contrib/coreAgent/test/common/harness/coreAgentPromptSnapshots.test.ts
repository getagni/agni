/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { URI } from '../../../../../../base/common/uri.js';
import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { IWorkspaceContextService } from '../../../../../../platform/workspace/common/workspace.js';
import { CORE_AGENT_PROMPT_DYNAMIC_BOUNDARY, buildCoreAgentPromptContext } from '../../../common/harness/prompts/coreAgentPromptShared.js';
import { buildCoreAgentAgentModePrompt } from '../../../common/harness/prompts/coreAgentAgentModePrompt.js';
import { buildCoreAgentPlanModePrompt } from '../../../common/harness/prompts/coreAgentPlanModePrompt.js';

suite('CoreAgent prompt snapshots', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const workspaceService = {
		getWorkspace: () => ({
			folders: [{ name: 'vscode', uri: URI.file('/Users/test/vscode') }],
		}),
	} as unknown as IWorkspaceContextService;

	test('agent prompt separates static and dynamic sections', () => {
		const context = buildCoreAgentPromptContext(workspaceService, undefined);
		const prompt = buildCoreAgentAgentModePrompt(context);
		const idx = prompt.indexOf(CORE_AGENT_PROMPT_DYNAMIC_BOUNDARY);
		assert.ok(idx > 100, 'static section should be substantial');
		assert.ok(prompt.indexOf('Workspace folders') > idx);
		assert.match(prompt, /# Safety/);
		assert.match(prompt, /# Avoid destructive actions/);
		assert.match(prompt, /# Using tools/);
		assert.match(prompt, /# Bias to action/);
	});

	test('plan prompt includes plan structure guidance', () => {
		const context = buildCoreAgentPromptContext(workspaceService, undefined);
		const prompt = buildCoreAgentPlanModePrompt(context);
		assert.match(prompt, /# Plan output/);
		assert.match(prompt, /Implementation steps/);
		assert.doesNotMatch(prompt, /# Executing actions with care/);
	});
});
