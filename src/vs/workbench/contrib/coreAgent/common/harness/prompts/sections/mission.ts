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
		'Persist until the task is done. Do not stop after a plan, a partial edit, or a text-only claim.',
		mode === CoreAgentHarnessMode.Agent
			? `Autonomous tasks complete only by calling ${taskComplete} with summary, acceptanceCriteria, and evidenceToolCallIds. Conversational lookup may complete with a direct answer.`
			: 'In Plan mode, finish by writing the plan; do not edit files.',
		'Terminal conditions: completed_verified, blocked_user_input, blocked_environment, budget_exhausted, stuck, cancelled, failed.',
	].join('\n');
}
