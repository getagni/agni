/*---------------------------------------------------------------------------------------------
 * Copyright (c) Microsoft Corporation. Licensed under the MIT License.
 *--------------------------------------------------------------------------------------------*/
export { CoreAgentHarnessRuntime as CoreAgentHarness } from './harness/coreAgentHarnessRuntime.js';
export type { ICoreAgentHarnessHost, ICoreAgentHarnessResult } from './harness/coreAgentHarnessRuntime.js';
export { CoreAgentHarnessMode, CoreAgentHarnessStopReason } from './harness/coreAgentHarnessTypes.js';
export { NativeAgentSession, shutdownNativeObservability } from './session.js';
export type { NativeAgentEvent } from './session.js';
export type { AgentQuestion } from './questions.js';
export * from './contracts.js';
export { CORE_AGENT_DEFAULT_MODEL_ID, resolveCoreAgentApiModelId } from './environment.js';
export { buildChatTitleMessages, CORE_AGENT_TITLE_MODEL_ID, normalizeChatTitle } from './coreAgentChatTitle.js';
export { authorizationHeader, buildChatCompletionsRequestBody, extractTextFromChatCompletionJson } from './openAiChatCompletions.js';
export { resolveCoreAgentProviderProfile } from './coreAgentProviderProfiles.js';
export { firecrawlSearch } from './firecrawl.js';
export { loadSweBenchInstances, runSweBenchInstance, collectModelPatch, prepareSweBenchCheckout, buildSweBenchPrompt, SWE_BENCH_COMPLETED_REASONS } from './benchmark/sweBenchAdapter.js';
export type { ISweBenchInstance, ISweBenchPrediction, IRunSweBenchInstanceOptions, IPreparedCheckout } from './benchmark/sweBenchAdapter.js';
