/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CORE_AGENT_DEFAULT_MAX_TOOL_ITERATIONS } from '../coreAgentConstants.js';

export interface ICoreAgentHarnessRunOptions {
	readonly maxIterations?: number;
}

export const DEFAULT_CORE_AGENT_HARNESS_OPTIONS: Required<ICoreAgentHarnessRunOptions> = {
	maxIterations: CORE_AGENT_DEFAULT_MAX_TOOL_ITERATIONS,
};

export enum CoreAgentHarnessMode {
	Ask = 'ask',
	Agent = 'agent',
	Edit = 'edit',
	Plan = 'plan',
}
