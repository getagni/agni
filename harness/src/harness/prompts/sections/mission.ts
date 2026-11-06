/* Copyright (c) 2026 Agni. Licensed under the GNU Affero General Public License v3.0. */
import { CoreAgentHarnessMode } from '../../coreAgentHarnessTypes.js';
import { CORE_AGENT_TOOL_OPENAI_NAMES } from '../../../coreAgentConstants.js';

export function buildMissionSection(mode: CoreAgentHarnessMode): string {
	const { askQuestions, taskComplete } = CORE_AGENT_TOOL_OPENAI_NAMES;
	return [
		'# Mission',
		`Request mode: ${mode}.`,
		'Stay on the original user objective and any explicit constraints.',
		`Ask with ${askQuestions} only when the missing choice changes the target, a destructive outcome, or acceptance criteria. Otherwise choose a sensible default and proceed.`,
		'If evidence supports multiple materially different targets, ask one focused question before editing or launching.',
		'Orient before mutating: map the user\'s words to the running surface or process they named, then to the code that produces it. If a workspace skill description matches, read that skill file and follow it.',
		'Persist until the task is done. Do not stop after a plan, a partial edit, or a text-only claim.',
		'Verify with ranked evidence. Higher rank wins; lower rank cannot complete the task:',
		'- Running surface: if the user asked to change something they can see or a running behavior, reload or restart and confirm the original symptom on that surface. If you cannot run it, say so.',
		'- Tests: otherwise run the tests that would fail without the change.',
		'- Compile and typecheck are never sufficient evidence of the original symptom.',
		mode === CoreAgentHarnessMode.Agent
			? `Autonomous tasks complete by calling ${taskComplete} with a summary when recorded evidence meets the ranked Verify bar. Conversational lookup may complete with a direct answer. The harness checks recorded results; compile output is never enough.`
			: 'In Plan mode, finish by writing the plan; do not edit files.',
		`If you are not converging, take a different action or ask with ${askQuestions}. The harness will ask rather than stop.`,
	].join('\n');
}
