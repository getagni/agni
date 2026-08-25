/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../base/common/uri.js';
import { parseChatFileLinkUri } from '../../../../../platform/agentHost/common/chatFileLink.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { IOpenerService } from '../../../../../platform/opener/common/opener.js';
import { IWorkbenchContribution } from '../../../../common/contributions.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { ITextResourceEditorInput } from '../../../../../platform/editor/common/editor.js';

/**
 * Resolves a `chat-file-link://` link (carrying a workspace-relative path, with
 * an optional `:line[:col]` suffix) to a workspace file and opens it in the
 * editor. Used by the chat markdown renderer to make bare file mentions in
 * model output clickable.
 *
 * The path is matched against every workspace folder: first as a relative path
 * under the folder, then (for multi-root workspaces) as a bare basename so a
 * mention like `file.ts` resolves even when the full path was not given. The
 * first existing file wins.
 */
export class ChatFileLinkOpenerContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.chat.chatFileLinkOpener';

	constructor(
		@IOpenerService openerService: IOpenerService,
		@IWorkspaceContextService private readonly _workspaceContextService: IWorkspaceContextService,
		@IFileService private readonly _fileService: IFileService,
		@IEditorService private readonly _editorService: IEditorService,
	) {
		super();
		this._register(openerService.registerOpener({
			open: async resource => this._open(resource),
		}));
	}

	private async _open(resource: URI | string): Promise<boolean> {
		const linkPath = parseChatFileLinkUri(resource);
		if (linkPath === undefined) {
			return false;
		}

		const { path, selection } = splitLineAndColumn(linkPath);
		const target = await this._resolveFile(path);
		if (!target) {
			return false;
		}

		const input: ITextResourceEditorInput = {
			resource: target,
			options: selection ? { selection, preserveFocus: false } : undefined,
		};
		await this._editorService.openEditor(input);
		return true;
	}

	private async _resolveFile(path: string): Promise<URI | undefined> {
		const folders = this._workspaceContextService.getWorkspace().folders;
		if (folders.length === 0) {
			return undefined;
		}

		// 1. Try the path verbatim, relative to each workspace folder. A leading
		//    `./` or `../` is normalized away so the join is clean.
		const normalized = path.replace(/^(\.\/|\.\.\/)+/, '');
		for (const folder of folders) {
			const candidate = URI.joinPath(folder.uri, normalized);
			if (await this._fileService.exists(candidate)) {
				return candidate;
			}
		}

		// 2. For a bare basename with no directory component, also try matching it
		//    under each workspace folder's `src` subtree, since chat often refers
		//    to source files by name only.
		if (!normalized.includes('/')) {
			for (const folder of folders) {
				const candidate = URI.joinPath(folder.uri, 'src', normalized);
				if (await this._fileService.exists(candidate)) {
					return candidate;
				}
			}
		}

		return undefined;
	}
}

/**
 * Splits an optional `:line[:col]` suffix off the end of a path, returning the
 * path and an editor selection. Returns the path unchanged when no suffix is
 * present.
 */
function splitLineAndColumn(path: string): { path: string; selection: { startLineNumber: number; startColumn: number; endLineNumber?: number; endColumn?: number } | undefined } {
	const match = /^(.*?)(?::(\d+))(?::(\d+))?$/.exec(path);
	if (!match) {
		return { path, selection: undefined };
	}
	const startLineNumber = parseInt(match[2], 10);
	if (!startLineNumber || startLineNumber < 1) {
		return { path: match[1], selection: undefined };
	}
	const startColumn = match[3] ? parseInt(match[3], 10) : 1;
	return {
		path: match[1],
		selection: {
			startLineNumber,
			startColumn: startColumn > 0 ? startColumn : 1,
			endLineNumber: startLineNumber,
			endColumn: startColumn > 0 ? startColumn : 1,
		},
	};
}
