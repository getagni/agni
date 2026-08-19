/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CORE_AGENT_DEFAULT_MAX_REPEATED_TOOL_FAILURES, CORE_AGENT_DEFAULT_MAX_TOOL_ITERATIONS, CORE_AGENT_DEFAULT_SOFT_PROGRESS_BUDGET, CORE_AGENT_HARD_ITERATION_CAP } from '../coreAgentConstants.js';

export interface ICoreAgentHarnessIterationLog {
	readonly iteration: number;
	readonly responseTextPreview: string;
	readonly toolCalls: readonly { name: string; toolCallId: string; parameters: unknown }[];
	readonly toolResults: readonly { toolCallId: string; preview: string; isError?: boolean }[];
}

export interface ICoreAgentHarnessRunOptions {
	readonly maxIterations?: number;
	readonly maxRepeatedToolFailures?: number;
	readonly collectStructuredOutcome?: boolean;
	readonly missionController?: boolean;
	readonly parallelScheduler?: boolean;
	readonly compaction?: boolean;
	readonly subagents?: boolean;
	readonly softProgressBudget?: number;
	readonly hardIterationCap?: number;
	readonly inputWindowTokens?: number;
	readonly maxParallelTools?: number;
}

export const DEFAULT_CORE_AGENT_HARNESS_OPTIONS: Required<Pick<ICoreAgentHarnessRunOptions, 'maxIterations' | 'maxRepeatedToolFailures' | 'softProgressBudget' | 'hardIterationCap'>> = {
	maxIterations: CORE_AGENT_DEFAULT_MAX_TOOL_ITERATIONS,
	maxRepeatedToolFailures: CORE_AGENT_DEFAULT_MAX_REPEATED_TOOL_FAILURES,
	softProgressBudget: CORE_AGENT_DEFAULT_SOFT_PROGRESS_BUDGET,
	hardIterationCap: CORE_AGENT_HARD_ITERATION_CAP,
};

export enum CoreAgentHarnessMode {
	Agent = 'agent',
	Plan = 'plan',
}

export enum CoreAgentHarnessStopReason {
	Completed = 'completed',
	CompletedVerified = 'completed_verified',
	EmptyPrompt = 'empty_prompt',
	EmptyOutput = 'empty_output',
	MaxIterations = 'max_iterations',
	Cancelled = 'cancelled',
	CircuitBreaker = 'circuit_breaker',
	Error = 'error',
	BlockedUserInput = 'blocked_user_input',
	BlockedEnvironment = 'blocked_environment',
	BudgetExhausted = 'budget_exhausted',
	Stuck = 'stuck',
	Failed = 'failed',
}

export enum CoreAgentMissionTerminalState {
	CompletedVerified = 'completed_verified',
	BlockedUserInput = 'blocked_user_input',
	BlockedEnvironment = 'blocked_environment',
	BudgetExhausted = 'budget_exhausted',
	Stuck = 'stuck',
	Cancelled = 'cancelled',
	Failed = 'failed',
}

export interface ICoreAgentNormalizedCall {
	readonly name: string;
	readonly toolCallId: string;
	readonly parameters: Record<string, unknown>;
	readonly signature: string;
	readonly isError?: boolean;
	readonly durationMs?: number;
	readonly mutating?: boolean;
}

export interface ICoreAgentHarnessMutation {
	readonly path: string;
	readonly toolCallId: string;
}

export interface ICoreAgentVerificationEvidence {
	readonly toolCallId: string;
	readonly summary: string;
}

export interface ICoreAgentHarnessError {
	readonly message: string;
	readonly toolCallId?: string;
	readonly toolName?: string;
}

export interface ICoreAgentHarnessStructuredOutcome {
	readonly stopReason: CoreAgentHarnessStopReason;
	readonly iterations: number;
	readonly batches: number;
	readonly normalizedCalls: readonly ICoreAgentNormalizedCall[];
	readonly duplicateCallRate: number;
	readonly errors: readonly ICoreAgentHarnessError[];
	readonly elapsedMs: number;
	readonly approximateContextTokens: number;
	readonly mutations: readonly ICoreAgentHarnessMutation[];
	readonly verificationEvidence: readonly ICoreAgentVerificationEvidence[];
	readonly iterationTrace: readonly ICoreAgentHarnessIterationLog[];
	readonly terminalState?: CoreAgentMissionTerminalState;
}
