/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { buildAvoidDestructiveActionsSection } from '../../../common/harness/prompts/sections/avoidDestructiveActions.js';
import { buildSafetySection } from '../../../common/harness/prompts/sections/safety.js';
import { buildToolUseSection } from '../../../common/harness/prompts/sections/toolUse.js';
import { buildWorkspaceInstructionsSection } from '../../../common/harness/prompts/sections/workspaceInstructions.js';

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
		assert.match(section, /review_plan and ask_questions/);
	});

	test('workspace instructions tell the model to follow AGENTS.md after session context', () => {
		const section = buildWorkspaceInstructionsSection();
		assert.match(section, /# Workspace instructions/);
		assert.match(section, /AGENTS\.md/);
		assert.match(section, /session context/);
		assert.match(section, /do not override the Safety rules/i);
	});
});
