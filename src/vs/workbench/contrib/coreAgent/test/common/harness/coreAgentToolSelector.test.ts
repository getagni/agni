/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { AskQuestionsToolId } from '../../../../chat/common/tools/builtinTools/askQuestionsTool.js';
import { ReviewPlanToolId } from '../../../../chat/common/tools/builtinTools/reviewPlanTool.js';
import { TaskCompleteToolData } from '../../../../chat/common/tools/builtinTools/taskCompleteTool.js';
import { CoreAgentHarnessMode } from '../../../common/harness/coreAgentHarnessTypes.js';
import { getCoreAgentToolIdsForMode, resolveCoreAgentTools } from '../../../common/harness/coreAgentToolSelector.js';
import {
	CORE_AGENT_APPLY_PATCH_TOOL_ID,
	CORE_AGENT_GREP_SEARCH_TOOL_ID,
	CORE_AGENT_LIST_DIR_TOOL_ID,
	CORE_AGENT_READ_FILE_TOOL_ID,
	CORE_AGENT_REPLACE_STRING_TOOL_ID,
	CORE_AGENT_RUN_SHELL_TOOL_ID,
	CORE_AGENT_RUN_SUBAGENT_TOOL_ID,
	CORE_AGENT_SHELL_JOB_TOOL_ID,
} from '../../../common/coreAgentConstants.js';

suite('CoreAgent tool selector', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('Agent mode exposes execution tools including run_shell', () => {
		const ids = getCoreAgentToolIdsForMode(CoreAgentHarnessMode.Agent);
		assert.ok(ids.includes(CORE_AGENT_READ_FILE_TOOL_ID));
		assert.ok(!ids.includes('coreAgent_indexFile'));
		assert.ok(ids.includes(CORE_AGENT_RUN_SHELL_TOOL_ID));
		assert.ok(ids.includes(CORE_AGENT_REPLACE_STRING_TOOL_ID));
		assert.ok(ids.includes(CORE_AGENT_APPLY_PATCH_TOOL_ID));
		assert.ok(!ids.includes(CORE_AGENT_RUN_SUBAGENT_TOOL_ID));
		assert.ok(ids.includes(CORE_AGENT_SHELL_JOB_TOOL_ID));
		assert.ok(ids.includes(AskQuestionsToolId));
		assert.ok(ids.includes('task_complete'));
	});

	test('task_complete overlay is a summary stop signal, not an evidence-ID citation', () => {
		const tools = resolveCoreAgentTools(CoreAgentHarnessMode.Agent, [TaskCompleteToolData]);
		const complete = tools.find(tool => tool.id === 'task_complete');
		assert.ok(complete);
		const properties = complete.inputSchema?.properties ?? {};
		assert.ok(properties['summary']);
		assert.strictEqual(properties['evidenceToolCallIds'], undefined);
		assert.strictEqual(properties['waivedChecks'], undefined);
		assert.doesNotMatch(complete.modelDescription, /evidenceToolCallIds/);
	});

	test('Plan mode excludes edit and shell tools', () => {
		const ids = getCoreAgentToolIdsForMode(CoreAgentHarnessMode.Plan);
		assert.ok(ids.includes(CORE_AGENT_READ_FILE_TOOL_ID));
		assert.ok(!ids.includes('coreAgent_indexFile'));
		assert.ok(ids.includes(CORE_AGENT_GREP_SEARCH_TOOL_ID));
		assert.ok(ids.includes(CORE_AGENT_LIST_DIR_TOOL_ID));
		assert.ok(!ids.includes(CORE_AGENT_REPLACE_STRING_TOOL_ID));
		assert.ok(!ids.includes(CORE_AGENT_RUN_SHELL_TOOL_ID));
		assert.ok(ids.includes(ReviewPlanToolId));
	});
});
