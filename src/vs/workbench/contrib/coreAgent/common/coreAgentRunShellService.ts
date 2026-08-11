/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../base/common/cancellation.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { type ICoreAgentRunShellExecuteArgs, type ICoreAgentRunShellExecuteResult } from '../../../../platform/coreAgent/common/coreAgentRunShellIpc.js';

export const ICoreAgentRunShellService = createDecorator<ICoreAgentRunShellService>('coreAgentRunShellService');

export interface ICoreAgentRunShellService {
	readonly _serviceBrand: undefined;
	execute(args: ICoreAgentRunShellExecuteArgs, token: CancellationToken): Promise<ICoreAgentRunShellExecuteResult>;
}
