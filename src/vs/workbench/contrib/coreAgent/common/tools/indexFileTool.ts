import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { isEqual } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { basename } from '../../../../../base/common/path.js';
import { localize } from '../../../../../nls.js';
import { ITreeSitterLibraryService } from '../../../../../editor/common/services/treeSitter/treeSitterLibraryService.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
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
import { grammarIdForFile, indexParsedTree, languageFromFilePath } from '../codeIndex/codeIndex.js';
import { TreeSitterIndexParser } from '../codeIndex/treeSitterIndexParser.js';
import { CORE_AGENT_INDEX_FILE_MAX_BYTES, CORE_AGENT_INDEX_FILE_TOOL_ID } from '../coreAgentConstants.js';
import { createCoreAgentToolErrorResult, formatMissingParameterError, getStringParam, normalizeToolParameters, resolveCoreAgentToolPath } from './coreAgentToolUtils.js';

export const CoreAgentIndexFileToolData: IToolData = {
	id: CORE_AGENT_INDEX_FILE_TOOL_ID,
	toolReferenceName: 'index',
	displayName: localize('coreAgent.indexFile.displayName', 'Index File'),
	modelDescription: 'Optional low-token orientation for large source files. Returns a compact skeleton: imports, types, and function signatures with [start-end] line ranges. Do not use for small files — read_file them directly. May be batched in the same turn as other read/search tools. REQUIRED: filePath. Falls back: use read_file with offset/limit on unsupported languages.',
	source: ToolDataSource.Internal,
	alwaysDisplayInputOutput: true,
	inputSchema: {
		type: 'object',
		required: ['filePath'],
		properties: {
			filePath: { type: 'string', description: 'Absolute or workspace-relative path to the file.' },
		},
	},
};

export class CoreAgentIndexFileTool implements IToolImpl {

	private readonly _indexParser: Pick<TreeSitterIndexParser, 'parse'>;

	constructor(
		indexParser: Pick<TreeSitterIndexParser, 'parse'> | undefined,
		@IFileService private readonly _fileService: IFileService,
		@IWorkspaceContextService private readonly _workspaceContextService: IWorkspaceContextService,
		@ITreeSitterLibraryService treeSitterLibraryService: ITreeSitterLibraryService,
	) {
		this._indexParser = indexParser ?? new TreeSitterIndexParser(treeSitterLibraryService);
	}

	async prepareToolInvocation(context: IToolInvocationPreparationContext, _token: CancellationToken): Promise<IPreparedToolInvocation | undefined> {
		const params = normalizeToolParameters(context.parameters);
		const filePath = getStringParam(params, ['filePath', 'path', 'target_file']) ?? '?';
		let label = filePath;
		try {
			label = basename(resolveCoreAgentToolPath(filePath, context.workingDirectory, this._workspaceContextService).fsPath);
		} catch {
			// keep raw path
		}
		return {
			invocationMessage: localize('coreAgent.indexFile.invocation', 'Indexing {0}', label),
			pastTenseMessage: localize('coreAgent.indexFile.pastTense', 'Indexed {0}', label),
		};
	}

	async invoke(invocation: IToolInvocation, _countTokens: CountTokensCallback, _progress: ToolProgress, token: CancellationToken): Promise<IToolResult> {
		const params = normalizeToolParameters(invocation.parameters);
		const filePath = getStringParam(params, ['filePath', 'path', 'target_file']);
		if (!filePath) {
			return createCoreAgentToolErrorResult(formatMissingParameterError(
				'index',
				'filePath',
				'index({ "filePath": "src/foo.ts" })',
				'index({ "filePath": "src/main.rs" })',
			));
		}

		let uri: URI;
		try {
			uri = resolveCoreAgentToolPath(filePath, invocation.context?.workingDirectory, this._workspaceContextService);
			this._assertInWorkspace(uri, invocation.context?.workingDirectory);
		} catch (err) {
			const message = err instanceof Error ? err.message : String(err);
			return createCoreAgentToolErrorResult(message);
		}

		let stat;
		try {
			stat = await this._fileService.stat(uri);
		} catch (err) {
			const message = err instanceof Error ? err.message : String(err);
			return createCoreAgentToolErrorResult(localize('coreAgent.indexFile.failed', 'Could not index file: {0}', message));
		}

		if (stat.isDirectory) {
			return createCoreAgentToolErrorResult(localize('coreAgent.indexFile.isDirectory', '{0} is a directory. Use list_dir instead.', uri.fsPath));
		}

		if (stat.size > CORE_AGENT_INDEX_FILE_MAX_BYTES) {
			return createCoreAgentToolErrorResult(localize(
				'coreAgent.indexFile.tooLarge',
				'File too large ({0} bytes, max {1}). Use read_file with offset/limit instead.',
				stat.size,
				CORE_AGENT_INDEX_FILE_MAX_BYTES,
			));
		}

		const language = languageFromFilePath(uri.path);
		if (!language) {
			const ext = uri.path.includes('.') ? uri.path.slice(uri.path.lastIndexOf('.')) : '(no extension)';
			return createCoreAgentToolErrorResult(localize(
				'coreAgent.indexFile.unsupported',
				'Unsupported file type: {0}. Use the read_file tool instead.',
				ext,
			));
		}

		const content = await this._fileService.readFile(uri, undefined, token);
		const text = content.value.toString();
		const root = await this._indexParser.parse(text, grammarIdForFile(uri.path, language));
		if (!root) {
			return createCoreAgentToolErrorResult(localize(
				'coreAgent.indexFile.parseFailed',
				'Could not parse {0}. Use read_file with offset/limit instead.',
				uri.fsPath,
			));
		}

		const skeleton = indexParsedTree(root, language).replace(/\n+$/, '');
		if (!skeleton) {
			return createToolSimpleTextResult(localize(
				'coreAgent.indexFile.empty',
				'No indexable structure in {0}. Use read_file with offset/limit instead.',
				uri.fsPath,
			));
		}
		return createToolSimpleTextResult(skeleton);
	}

	private _assertInWorkspace(uri: URI, workingDirectory?: URI): void {
		const folders = this._workspaceContextService.getWorkspace().folders;
		const bases = workingDirectory ? [workingDirectory, ...folders.map(f => f.uri)] : folders.map(f => f.uri);
		if (bases.some(base => isEqual(base, uri) || uri.fsPath.startsWith(base.fsPath + '/'))) {
			return;
		}
		throw new Error(localize('coreAgent.pathOutsideWorkspace', 'Path is outside the workspace: {0}', uri.fsPath));
	}
}
