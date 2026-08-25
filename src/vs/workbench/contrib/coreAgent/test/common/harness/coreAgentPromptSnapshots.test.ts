/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { URI } from '../../../../../../base/common/uri.js';
import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { IWorkspaceContextService } from '../../../../../../platform/workspace/common/workspace.js';
import { formatWorkspaceAgentsMdSection } from '../../../common/harness/coreAgentAgentsMd.js';
import { formatWorkspaceSkillsIndexSection } from '../../../common/harness/coreAgentWorkspaceSkills.js';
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
		assert.match(prompt, /# Mission/);
		assert.doesNotMatch(prompt, /Chat panel vs Agents window|composite bar|session tabs/i);
		assert.doesNotMatch(prompt, /budget_exhausted|mission budget was exhausted/i);
		assert.doesNotMatch(prompt, /evidenceToolCallIds/);
		assert.match(prompt, /# Workspace skills/);
		assert.match(prompt, /# User-facing changes/);
		assert.match(prompt, /end to end/i);
		assert.match(prompt, /never sufficient/i);
		assert.doesNotMatch(prompt, /compile and run the relevant tests before saying done/i);
		assert.ok(prompt.indexOf('# Workspace skills') < idx);
		assert.ok(prompt.indexOf('# User-facing changes') < idx);
		assert.ok(prompt.length < 20_000, `agent prompt grew too large: ${prompt.length}`);
	});

	test('plan prompt includes workspace skills but not user-facing implementation rules', () => {
		const context = buildCoreAgentPromptContext(workspaceService, undefined);
		const prompt = buildCoreAgentPlanModePrompt(context);
		assert.match(prompt, /# Workspace skills/);
		assert.doesNotMatch(prompt, /# User-facing changes/);
		assert.doesNotMatch(prompt, /compile and run the relevant tests before saying done/i);
	});

	test('plan prompt includes plan structure guidance', () => {
		const context = buildCoreAgentPromptContext(workspaceService, undefined);
		const prompt = buildCoreAgentPlanModePrompt(context);
		assert.match(prompt, /# Plan output/);
		assert.match(prompt, /Implementation steps/);
		assert.doesNotMatch(prompt, /# Executing actions with care/);
	});

	test('agent prompt keeps workspace instructions static and AGENTS.md after the boundary', () => {
		const context = {
			...buildCoreAgentPromptContext(workspaceService, undefined),
			agentsMdSection: formatWorkspaceAgentsMdSection([
				{ folderName: 'vscode', content: 'Always use scripts/test.sh.' },
			]),
		};
		const prompt = buildCoreAgentAgentModePrompt(context);
		const idx = prompt.indexOf(CORE_AGENT_PROMPT_DYNAMIC_BOUNDARY);
		assert.ok(prompt.indexOf('# Workspace instructions') < idx);
		assert.ok(prompt.indexOf('# Workspace agent instructions (AGENTS.md)') > idx);
		assert.ok(prompt.indexOf('Always use scripts/test.sh.') > prompt.indexOf('Workspace folders'));
	});

	test('plan prompt includes AGENTS.md after the boundary when provided', () => {
		const context = {
			...buildCoreAgentPromptContext(workspaceService, undefined),
			agentsMdSection: formatWorkspaceAgentsMdSection([
				{ folderName: 'vscode', content: 'Plan against AGENTS.md.' },
			]),
		};
		const prompt = buildCoreAgentPlanModePrompt(context);
		const idx = prompt.indexOf(CORE_AGENT_PROMPT_DYNAMIC_BOUNDARY);
		assert.ok(prompt.indexOf('# Workspace instructions') < idx);
		assert.ok(prompt.indexOf('Plan against AGENTS.md.') > idx);
	});

	test('omits AGENTS.md section when none was loaded', () => {
		const context = buildCoreAgentPromptContext(workspaceService, undefined);
		const prompt = buildCoreAgentAgentModePrompt(context);
		assert.doesNotMatch(prompt, /# Workspace agent instructions \(AGENTS\.md\)/);
		assert.match(prompt, /# Workspace instructions/);
	});

	test('agent prompt keeps skills instructions static and the index after the boundary', () => {
		const context = {
			...buildCoreAgentPromptContext(workspaceService, undefined),
			skillsIndexSection: formatWorkspaceSkillsIndexSection([
				{ name: 'launch', description: 'Boot the app.', filePath: '.agents/skills/launch/SKILL.md' },
			]),
		};
		const prompt = buildCoreAgentAgentModePrompt(context);
		const idx = prompt.indexOf(CORE_AGENT_PROMPT_DYNAMIC_BOUNDARY);
		assert.ok(prompt.indexOf('# Workspace skills') < idx);
		assert.ok(prompt.indexOf('# Workspace skills (index)') > idx);
		assert.ok(prompt.indexOf('.agents/skills/launch/SKILL.md') > idx);
	});

	test('omits skills index when none was loaded', () => {
		const context = buildCoreAgentPromptContext(workspaceService, undefined);
		const prompt = buildCoreAgentAgentModePrompt(context);
		assert.doesNotMatch(prompt, /# Workspace skills \(index\)/);
		assert.match(prompt, /# Workspace skills/);
	});
});
