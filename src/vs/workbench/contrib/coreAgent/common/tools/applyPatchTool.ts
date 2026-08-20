import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { basename } from '../../../../../base/common/path.js';
import { localize } from '../../../../../nls.js';
import { FileOperationError, FileOperationResult, IFileService } from '../../../../../platform/files/common/files.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import {
	CountTokensCallback,
	IPreparedToolInvocation,
	IToolData,
	IToolImpl,
	IToolInvocation,
	IToolInvocationPreparationContext,
	IToolResult,
	ToolDataSource,
	ToolProgress,
} from '../../../chat/common/tools/languageModelToolsService.js';
import { createToolSimpleTextResult } from '../../../chat/common/tools/builtinTools/toolHelpers.js';
import { CORE_AGENT_APPLY_PATCH_TOOL_ID } from '../coreAgentConstants.js';
import { CORE_AGENT_EDIT_DO_NOT_REREAD, formatNotFoundHint, formatOccurrenceSnippets, formatSuccessfulReplacementDetails } from './coreAgentEditPreview.js';
import { createCoreAgentToolErrorResult, formatMissingParameterError, getRawStringParam, getStringParam, normalizeToolParameters, resolveCoreAgentToolPath } from './coreAgentToolUtils.js';
import { formatCoreAgentToolResult } from './coreAgentToolResult.js';

export interface ICoreAgentPatchHunk {
	readonly oldString: string;
	readonly newString: string;
}

export const CoreAgentApplyPatchToolData: IToolData = {
	id: CORE_AGENT_APPLY_PATCH_TOOL_ID,
	toolReferenceName: 'apply_patch',
	displayName: localize('coreAgent.applyPatch.displayName', 'Apply Patch'),
	modelDescription: 'Use when creating a file or applying multiple hunks in one file. Do not use for a single unique string replacement — use replace_string_in_file. The result includes a numbered snippet of the new region — do not re-read the file after success. REQUIRED: filePath, hunks[{oldString,newString}]. Create a file with one hunk whose oldString is empty. Example: apply_patch({"filePath":"a.ts","hunks":[{"oldString":"","newString":"export const x = 1;"}]})',
	source: ToolDataSource.Internal,
	alwaysDisplayInputOutput: true,
	inputSchema: {
		type: 'object',
		required: ['filePath', 'hunks'],
		properties: {
			filePath: { type: 'string', description: 'Absolute or workspace-relative path.' },
			hunks: {
				type: 'array',
				minItems: 1,
				items: {
					type: 'object',
					required: ['oldString', 'newString'],
					properties: {
						oldString: { type: 'string', description: 'Exact text to replace. Empty string creates or appends when the file is new.' },
						newString: { type: 'string', description: 'Replacement text.' },
					},
				},
			},
		},
	},
};

export function parseApplyPatchHunks(parameters: unknown): { ok: true; filePath: string; hunks: ICoreAgentPatchHunk[] } | { ok: false; error: string } {
	const params = normalizeToolParameters(parameters);
	const filePath = getStringParam(params, ['filePath', 'path', 'target_file']);
	if (!filePath) {
		return { ok: false, error: formatMissingParameterError('apply_patch', 'filePath', 'apply_patch({ "filePath": "a.ts", "hunks": [{ "oldString": "x", "newString": "y" }] })') };
	}
	const raw = params.hunks ?? params.edits ?? params.replacements;
	if (!Array.isArray(raw) || raw.length === 0) {
		return { ok: false, error: formatMissingParameterError('apply_patch', 'hunks', 'apply_patch({ "filePath": "a.ts", "hunks": [{ "oldString": "x", "newString": "y" }] })') };
	}
	const hunks: ICoreAgentPatchHunk[] = [];
	for (const item of raw) {
		if (!item || typeof item !== 'object') {
			return { ok: false, error: 'Each hunk must be an object with oldString and newString.' };
		}
		const record = item as Record<string, unknown>;
		const oldString = getRawStringParam(record, ['oldString', 'old_string', 'search']) ?? '';
		const newString = getRawStringParam(record, ['newString', 'new_string', 'replace']);
		if (newString === undefined) {
			return { ok: false, error: 'Each hunk requires newString.' };
		}
		hunks.push({ oldString, newString });
	}
	return { ok: true, filePath, hunks };
}

export class CoreAgentApplyPatchTool implements IToolImpl {

	constructor(
		@IFileService private readonly _fileService: IFileService,
		@IWorkspaceContextService private readonly _workspaceContextService: IWorkspaceContextService,
	) { }

	async prepareToolInvocation(context: IToolInvocationPreparationContext, _token: CancellationToken): Promise<IPreparedToolInvocation | undefined> {
		const parsed = parseApplyPatchHunks(context.parameters);
		const label = parsed.ok ? basename(parsed.filePath) : '?';
		return {
			invocationMessage: localize('coreAgent.applyPatch.invocation', 'Patching {0}', label),
			pastTenseMessage: localize('coreAgent.applyPatch.pastTense', 'Patched {0}', label),
		};
	}

	async invoke(invocation: IToolInvocation, _countTokens: CountTokensCallback, _progress: ToolProgress, token: CancellationToken): Promise<IToolResult> {
		const parsed = parseApplyPatchHunks(invocation.parameters);
		if (!parsed.ok) {
			return createCoreAgentToolErrorResult(formatCoreAgentToolResult({
				status: 'error',
				summary: parsed.error,
				retryable: true,
				suggestedAction: 'Provide filePath and hunks[{oldString,newString}].',
			}));
		}

		let uri;
		try {
			uri = resolveCoreAgentToolPath(parsed.filePath, invocation.context?.workingDirectory, this._workspaceContextService);
		} catch (err) {
			const message = err instanceof Error ? err.message : String(err);
			return createCoreAgentToolErrorResult(message);
		}

		let original = '';
		let created = false;
		try {
			const content = await this._fileService.readFile(uri, undefined, token);
			original = content.value.toString();
		} catch (err) {
			const missing = err instanceof FileOperationError && err.fileOperationResult === FileOperationResult.FILE_NOT_FOUND;
			if (!missing) {
				const message = err instanceof Error ? err.message : String(err);
				return createCoreAgentToolErrorResult(localize('coreAgent.applyPatch.readFailed', 'Could not read file: {0}', message));
			}
			if (!(parsed.hunks.length === 1 && parsed.hunks[0]!.oldString === '')) {
				return createCoreAgentToolErrorResult(localize('coreAgent.applyPatch.missing', 'File does not exist: {0}. Create it with a single hunk whose oldString is empty.', uri.fsPath));
			}
			created = true;
		}

		let updated = original;
		const snippetStarts: { start: number; newString: string }[] = [];
		for (const hunk of parsed.hunks) {
			if (hunk.oldString === '') {
				updated = hunk.newString;
				snippetStarts.push({ start: 0, newString: hunk.newString });
				continue;
			}
			const occurrences = updated.split(hunk.oldString).length - 1;
			if (occurrences === 0) {
				return createCoreAgentToolErrorResult(formatCoreAgentToolResult({
					status: 'error',
					summary: localize('coreAgent.applyPatch.notFound', 'Could not find hunk text in {0}.', uri.fsPath),
					retryable: true,
					suggestedAction: 'Retry with unique oldString from the snippets below. Do not re-read the whole file.',
					details: formatNotFoundHint(updated, hunk.oldString),
				}));
			}
			if (occurrences > 1) {
				return createCoreAgentToolErrorResult(formatCoreAgentToolResult({
					status: 'error',
					summary: localize('coreAgent.applyPatch.multiple', 'Hunk matched {0} times in {1}. Provide more unique context.', occurrences, uri.fsPath),
					retryable: true,
					suggestedAction: 'Expand oldString with surrounding lines from the match snippets. Do not re-read the whole file.',
					details: formatOccurrenceSnippets(updated, hunk.oldString),
				}));
			}
			const start = updated.indexOf(hunk.oldString);
			updated = updated.replace(hunk.oldString, hunk.newString);
			snippetStarts.push({ start, newString: hunk.newString });
		}

		try {
			await this._fileService.writeFile(uri, VSBuffer.fromString(updated));
		} catch (err) {
			const message = err instanceof Error ? err.message : String(err);
			return createCoreAgentToolErrorResult(localize('coreAgent.applyPatch.writeFailed', 'Could not write file: {0}', message));
		}

		const details = snippetStarts
			.map(entry => formatSuccessfulReplacementDetails(updated, entry.start, entry.newString))
			.filter((snippet, index, all) => all.indexOf(snippet) === index)
			.join('\n\n');
		return createToolSimpleTextResult(formatCoreAgentToolResult({
			status: 'ok',
			summary: created ? `Created ${uri.fsPath}.` : `Updated ${uri.fsPath} (${parsed.hunks.length} hunks).`,
			suggestedAction: CORE_AGENT_EDIT_DO_NOT_REREAD,
			details,
		}));
	}
}
