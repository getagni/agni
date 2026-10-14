/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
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
	CORE_AGENT_IDENTITY,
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
			CORE_AGENT_IDENTITY,
			buildSafetySection(),
			buildSystemRulesSection(),
			buildWorkspaceInstructionsSection(),
			buildWorkspaceSkillsSection(),
			buildMissionSection(CoreAgentHarnessMode.Plan),
			buildDoingTasksSection({ allowEdits: false, allowTerminal: false }),
			buildToolUseSection({ mode: 'plan', webSearchEnabled: context.webSearchEnabled }),
			buildOutputEfficiencySection(),
			buildPlanOutputSection(),
			'You are in Plan mode. Research the codebase and produce a detailed markdown implementation plan.',
		],
		dynamicParts.filter((part): part is string => !!part),
	);
}
