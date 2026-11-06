/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Agni. All rights reserved.
 *  Licensed under the GNU Affero General Public License v3.0. See LICENSE.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CoreAgentHarnessMode } from '../coreAgentHarnessTypes.js';
import { buildDoingTasksSection } from './sections/doingTasks.js';
import { buildMissionSection } from './sections/mission.js';
import { buildOutputEfficiencySection } from './sections/outputEfficiency.js';
import { buildPlanOutputSection } from './sections/planOutput.js';
import { buildSafetySection } from './sections/safety.js';
import { buildSystemRulesSection } from './sections/systemRules.js';
import { buildToolUseSection } from './sections/toolUse.js';
import { buildWorkspaceInstructionsSection } from './sections/workspaceInstructions.js';
import { buildWorkspaceSkillsSection } from './sections/workspaceSkills.js';
import {
	assemblePrompt,
	buildEnvironmentSection,
	buildCoreAgentIdentitySection,
	buildPlanModeInstructionsSection,
	ICoreAgentPromptContext,
} from './coreAgentPromptShared.js';

export function buildCoreAgentPlanModePrompt(context: ICoreAgentPromptContext): string {
	const dynamicParts = [
		buildEnvironmentSection(context),
		context.workspaceLine,
		context.cwdLine,
		context.requestContextSection,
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
			buildMissionSection(CoreAgentHarnessMode.Plan),
			buildDoingTasksSection({ allowEdits: false, allowTerminal: false }),
			buildToolUseSection({ mode: 'plan', webSearchEnabled: context.webSearchEnabled }),
			buildOutputEfficiencySection(),
			buildPlanOutputSection(),
			buildPlanModeInstructionsSection(),
		],
		dynamicParts.filter((part): part is string => !!part),
	);
}
