/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../base/common/lifecycle.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IWorkbenchContribution, WorkbenchPhase, registerWorkbenchContribution2 } from '../../../common/contributions.js';
import { ILanguageModelToolsService } from '../../chat/common/tools/languageModelToolsService.js';
import { CoreAgentApplyPatchTool, CoreAgentApplyPatchToolData } from '../common/tools/applyPatchTool.js';
import { CoreAgentGrepSearchTool, CoreAgentGrepSearchToolData } from '../common/tools/grepSearchTool.js';
import { CoreAgentIndexFileTool, CoreAgentIndexFileToolData } from '../common/tools/indexFileTool.js';
import { CoreAgentListDirTool, CoreAgentListDirToolData } from '../common/tools/listDirTool.js';
import { CoreAgentReadFileTool, CoreAgentReadFileToolData } from '../common/tools/readFileTool.js';
import { CoreAgentReplaceStringTool, CoreAgentReplaceStringToolData } from '../common/tools/replaceStringTool.js';
import { CoreAgentRunShellTool, CoreAgentRunShellToolData } from '../common/tools/runShellTool.js';
import { CoreAgentRunShellJobTool, CoreAgentRunShellJobToolData } from '../common/tools/runShellJobTool.js';

export class CoreAgentToolsContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.coreAgentTools';

	constructor(
		@ILanguageModelToolsService toolsService: ILanguageModelToolsService,
		@IInstantiationService instantiationService: IInstantiationService,
	) {
		super();

		const readFileTool = instantiationService.createInstance(CoreAgentReadFileTool);
		this._register(toolsService.registerTool(CoreAgentReadFileToolData, readFileTool));
		this._register(toolsService.readToolSet.addTool(CoreAgentReadFileToolData));

		const indexFileTool = instantiationService.createInstance(CoreAgentIndexFileTool, undefined);
		this._register(toolsService.registerTool(CoreAgentIndexFileToolData, indexFileTool));
		this._register(toolsService.readToolSet.addTool(CoreAgentIndexFileToolData));

		const listDirTool = instantiationService.createInstance(CoreAgentListDirTool);
		this._register(toolsService.registerTool(CoreAgentListDirToolData, listDirTool));
		this._register(toolsService.readToolSet.addTool(CoreAgentListDirToolData));

		const grepSearchTool = instantiationService.createInstance(CoreAgentGrepSearchTool);
		this._register(toolsService.registerTool(CoreAgentGrepSearchToolData, grepSearchTool));

		const replaceStringTool = instantiationService.createInstance(CoreAgentReplaceStringTool);
		this._register(toolsService.registerTool(CoreAgentReplaceStringToolData, replaceStringTool));

		const applyPatchTool = instantiationService.createInstance(CoreAgentApplyPatchTool);
		this._register(toolsService.registerTool(CoreAgentApplyPatchToolData, applyPatchTool));

		const runShellTool = instantiationService.createInstance(CoreAgentRunShellTool);
		this._register(toolsService.registerTool(CoreAgentRunShellToolData, runShellTool));

		const runShellJobTool = new CoreAgentRunShellJobTool();
		this._register(toolsService.registerTool(CoreAgentRunShellJobToolData, runShellJobTool));

		// run_subagent is kept in common/tools but not registered until a nested harness exists.
	}
}

export function registerCoreAgentToolsContribution(): void {
	registerWorkbenchContribution2(CoreAgentToolsContribution.ID, CoreAgentToolsContribution, WorkbenchPhase.AfterRestored);
}
