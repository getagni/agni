/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CoreAgentHarnessMode } from '../coreAgentHarnessTypes.js';
import { buildActionsWithCareSection } from './sections/actionsWithCare.js';
import { buildAvoidDestructiveActionsSection } from './sections/avoidDestructiveActions.js';
import { buildBiasToActionSection } from './sections/biasToAction.js';
import { buildDoingTasksSection } from './sections/doingTasks.js';
import { buildMissionSection } from './sections/mission.js';
import { buildOutputEfficiencySection } from './sections/outputEfficiency.js';
import { buildSafetySection } from './sections/safety.js';
import { buildSystemRulesSection } from './sections/systemRules.js';
import { buildTestingSection } from './sections/testing.js';
import { buildToolUseSection } from './sections/toolUse.js';
import { buildUserFacingChangesSection } from './sections/userFacingChanges.js';
import { buildWorkspaceInstructionsSection } from './sections/workspaceInstructions.js';
import { buildWorkspaceSkillsSection } from './sections/workspaceSkills.js';
import {
	AGENT_MODE_BEHAVIOR,
	assemblePrompt,
	buildEnvironmentSection,
	CORE_AGENT_IDENTITY,
	CORE_AGENT_TOOL_CALLING_INSTRUCTIONS,
	ICoreAgentPromptContext,
} from './coreAgentPromptShared.js';

export function buildCoreAgentAgentModePrompt(context: ICoreAgentPromptContext): string {
	const dynamicParts = [
		buildEnvironmentSection(context),
		context.workspaceLine,
		context.cwdLine,
		context.requestContextSection,
		context.planContext ? `Approved implementation plan:\n${context.planContext}` : undefined,
		context.skillsIndexSection,
		context.agentsMdSection,
	];

	return assemblePrompt(
		[
			CORE_AGENT_IDENTITY,
			buildSafetySection(),
			buildSystemRulesSection(),
			buildWorkspaceInstructionsSection(),
			buildWorkspaceSkillsSection(),
			buildMissionSection(CoreAgentHarnessMode.Agent),
			buildDoingTasksSection({ allowEdits: true, allowTerminal: true }),
			buildTestingSection(),
			buildUserFacingChangesSection(),
			buildBiasToActionSection(),
			buildActionsWithCareSection(),
			buildAvoidDestructiveActionsSection(),
			buildToolUseSection({ mode: 'agent', webSearchEnabled: context.webSearchEnabled }),
			buildOutputEfficiencySection({ maxWordsBetweenTools: 50 }),
			AGENT_MODE_BEHAVIOR,
			CORE_AGENT_TOOL_CALLING_INSTRUCTIONS,
			'You are in Agent mode. Complete coding tasks autonomously using the available tools.',
		],
		dynamicParts.filter((part): part is string => !!part),
	);
}
