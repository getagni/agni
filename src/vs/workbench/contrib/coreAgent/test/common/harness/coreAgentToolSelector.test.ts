/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { AskQuestionsToolId } from '../../../../chat/common/tools/builtinTools/askQuestionsTool.js';
import { ReviewPlanToolId } from '../../../../chat/common/tools/builtinTools/reviewPlanTool.js';
import { TerminalToolId } from '../../../../chat/common/tools/terminalToolIds.js';
import { CoreAgentHarnessMode } from '../../../common/harness/coreAgentHarnessTypes.js';
import { getCoreAgentToolIdsForMode } from '../../../common/harness/coreAgentToolSelector.js';
import {
	CORE_AGENT_GREP_SEARCH_TOOL_ID,
	CORE_AGENT_LIST_DIR_TOOL_ID,
	CORE_AGENT_READ_FILE_TOOL_ID,
	CORE_AGENT_REPLACE_STRING_TOOL_ID,
} from '../../../common/coreAgentConstants.js';

suite('CoreAgent tool selector', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('Agent mode exposes execution tools including terminal', () => {
		const ids = getCoreAgentToolIdsForMode(CoreAgentHarnessMode.Agent);
		assert.ok(ids.includes(TerminalToolId.RunInTerminal));
		assert.ok(ids.includes(CORE_AGENT_REPLACE_STRING_TOOL_ID));
		assert.ok(ids.includes(AskQuestionsToolId));
	});

	test('Plan mode excludes edit and terminal tools', () => {
		const ids = getCoreAgentToolIdsForMode(CoreAgentHarnessMode.Plan);
		assert.ok(ids.includes(CORE_AGENT_READ_FILE_TOOL_ID));
		assert.ok(ids.includes(CORE_AGENT_GREP_SEARCH_TOOL_ID));
		assert.ok(ids.includes(CORE_AGENT_LIST_DIR_TOOL_ID));
		assert.ok(!ids.includes(CORE_AGENT_REPLACE_STRING_TOOL_ID));
		assert.ok(!ids.includes(TerminalToolId.RunInTerminal));
		assert.ok(ids.includes(ReviewPlanToolId));
	});
});
