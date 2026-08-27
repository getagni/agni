/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { buildAvoidDestructiveActionsSection } from '../../../common/harness/prompts/sections/avoidDestructiveActions.js';
import { AGENT_MODE_BEHAVIOR } from '../../../common/harness/prompts/coreAgentPromptShared.js';
import { buildDoingTasksSection } from '../../../common/harness/prompts/sections/doingTasks.js';
import { buildSafetySection } from '../../../common/harness/prompts/sections/safety.js';
import { buildToolUseSection } from '../../../common/harness/prompts/sections/toolUse.js';
import { buildUserFacingChangesSection } from '../../../common/harness/prompts/sections/userFacingChanges.js';
import { buildWorkspaceInstructionsSection } from '../../../common/harness/prompts/sections/workspaceInstructions.js';
import { buildWorkspaceSkillsSection } from '../../../common/harness/prompts/sections/workspaceSkills.js';
import { buildMissionSection } from '../../../common/harness/prompts/sections/mission.js';
import { buildOutputEfficiencySection, visiblePrefixByWordLimit } from '../../../common/harness/prompts/sections/outputEfficiency.js';
import { CoreAgentHarnessMode } from '../../../common/harness/coreAgentHarnessTypes.js';

suite('CoreAgent prompt sections', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('safety section includes destructive action guidance', () => {
		assert.match(buildSafetySection(), /destructive|irreversible/i);
	});

	test('avoid destructive actions section covers shell and file risks', () => {
		const section = buildAvoidDestructiveActionsSection();
		assert.match(section, /# Avoid destructive actions/);
		assert.match(section, /run_shell/);
		assert.match(section, /chmod|delete|irreversible/i);
	});

	test('toolUse section prefers dedicated tools and run_shell for shell commands', () => {
		const section = buildToolUseSection({ mode: 'agent' });
		assert.match(section, /read_file.*grep_search/s);
		assert.match(section, /run_shell/);
	});

	test('toolUse section batches independent reads and avoids post-edit re-reads', () => {
		const section = buildToolUseSection({ mode: 'agent' });
		assert.match(section, /same turn/);
		assert.match(section, /Do not search serially/);
		assert.match(section, /Do not re-read a file after a successful/);
	});

	test('toolUse section allows small source reads and ranges for large files', () => {
		const section = buildToolUseSection({ mode: 'agent' });
		assert.match(section, /Small source files return full contents/);
		assert.match(section, /compact skeleton/);
		assert.match(section, /offset\/limit or ranges/);
		assert.doesNotMatch(section, /Use index /);
		assert.match(section, /apply_patch/);
	});

	test('toolUse agent section includes todo tracking guidance', () => {
		const section = buildToolUseSection({ mode: 'agent' });
		assert.match(section, /manage_todo_list/);
		assert.match(section, /three or more distinct steps/);
		assert.match(section, /complete todoList/);
		assert.match(section, /same tool batch/);
	});

	test('toolUse plan section omits todo tracking guidance', () => {
		const section = buildToolUseSection({ mode: 'plan' });
		assert.doesNotMatch(section, /todoList/);
		assert.match(section, /reviewPlan and askQuestions/);
	});

	test('workspace instructions tell the model to follow AGENTS.md after session context', () => {
		const section = buildWorkspaceInstructionsSection();
		assert.match(section, /# Workspace instructions/);
		assert.match(section, /AGENTS\.md/);
		assert.match(section, /session context/);
		assert.match(section, /do not override the Safety rules/i);
	});

	test('doing tasks requires evidence for the original symptom, not only file edits', () => {
		const section = buildDoingTasksSection({ allowEdits: true, allowTerminal: true });
		assert.match(section, /original symptom/i);
		assert.match(section, /files changed|files were edited/i);
	});

	test('doing tasks in agent mode requires end-to-end work against the Mission verify ranking', () => {
		const section = buildDoingTasksSection({ allowEdits: true, allowTerminal: true });
		assert.match(section, /end to end/i);
		assert.match(section, /Mission verify ranking/i);
		assert.doesNotMatch(section, /compile and run the relevant tests before saying done/i);
	});

	test('doing tasks in read-only mode omits the compile and test gate', () => {
		const section = buildDoingTasksSection({ allowEdits: false, allowTerminal: false });
		assert.doesNotMatch(section, /compile and run the relevant tests/i);
		assert.match(section, /read-only/i);
	});

	test('agent mode behavior requires Mission-ranked verification before saying done', () => {
		assert.match(AGENT_MODE_BEHAVIOR, /Mission ranking/i);
		assert.doesNotMatch(AGENT_MODE_BEHAVIOR, /compile and run tests before saying done/i);
	});

	test('workspace skills tell the model to read matching skill files', () => {
		const section = buildWorkspaceSkillsSection();
		assert.match(section, /# Workspace skills/);
		assert.match(section, /Workspace skills \(index\)/);
		assert.match(section, /read_file/);
		assert.match(section, /follow/i);
		assert.doesNotMatch(section, /SKILL\.md|\.agents\/|\.claude\/|launch\.sh|playwright/i);
	});

	test('user-facing changes require checking the running surface the user sees', () => {
		const section = buildUserFacingChangesSection();
		assert.match(section, /# User-facing changes/);
		assert.match(section, /looking at/i);
		assert.match(section, /source|typecheck/i);
		assert.match(section, /reload|restart/i);
		assert.match(section, /cannot run/i);
		assert.doesNotMatch(section, /chat-session-tabs|chat-composite-bar|playwright|\.agents\/|Code OSS/i);
	});

	test('output efficiency asks for short visible status instead of hiding narration', () => {
		const section = buildOutputEfficiencySection({ maxWordsBetweenTools: 50 });
		assert.match(section, /short user-visible status/i);
		assert.match(section, /50 words/);
		assert.doesNotMatch(section, /UI shows tool progress separately/);
		assert.doesNotMatch(section, /Do not narrate intermediate reasoning on tool turns/);
	});

	test('visiblePrefixByWordLimit keeps punctuation attached to the last kept word', () => {
		assert.strictEqual(visiblePrefixByWordLimit('one two three', 2), 'one two');
		assert.strictEqual(visiblePrefixByWordLimit('one two three four five', 3), 'one two three');
		assert.strictEqual(visiblePrefixByWordLimit('  alpha beta gamma', 2), '  alpha beta');
		assert.strictEqual(visiblePrefixByWordLimit('one two three', 10), 'one two three');
	});

	test('mission section is generic, ranks verification, and does not name this product\'s UI surfaces', () => {
		const section = buildMissionSection(CoreAgentHarnessMode.Agent);
		assert.match(section, /# Mission/);
		assert.match(section, /materially different targets/i);
		assert.match(section, /never sufficient/i);
		assert.match(section, /Orient before mutating/i);
		assert.doesNotMatch(section, /Chat panel|Agents window|session tabs|composite bar|Code OSS/i);
		assert.doesNotMatch(section, /budget_exhausted|mission budget/i);
		assert.doesNotMatch(section, /evidenceToolCallIds/);
		assert.match(section, /askQuestions/);
	});
});
