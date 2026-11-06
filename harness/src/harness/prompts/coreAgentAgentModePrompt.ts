/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Agni. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0. See LICENSE.txt in the project root for license information.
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
	assemblePrompt,
	buildEnvironmentSection,
	buildAgentModeBehaviorSection,
	buildAgentModeInstructionsSection,
	buildCoreAgentIdentitySection,
	buildCoreAgentToolCallingInstructionsSection,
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
			buildCoreAgentIdentitySection(),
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
			buildAgentModeBehaviorSection(),
			buildCoreAgentToolCallingInstructionsSection(),
			buildAgentModeInstructionsSection(),
		],
		dynamicParts.filter((part): part is string => !!part),
	);
}
