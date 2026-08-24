import assert from 'assert';
import { CancellationToken } from '../../../../../../base/common/cancellation.js';
import { URI } from '../../../../../../base/common/uri.js';
import { VSBuffer } from '../../../../../../base/common/buffer.js';
import { CancellationError } from '../../../../../../base/common/errors.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { FileOperationError, FileOperationResult, IFileService, IFileStat } from '../../../../../../platform/files/common/files.js';
import { ILogService } from '../../../../../../platform/log/common/log.js';
import { IWorkspaceFolder } from '../../../../../../platform/workspace/common/workspace.js';
import {
	formatWorkspaceSkillsIndexSection,
	loadWorkspaceSkills,
	matchingWorkspaceSkills,
	parseSkillIndexMetadata,
	type IWorkspaceSkillIndexEntry,
} from '../../../common/harness/coreAgentWorkspaceSkills.js';

function folder(name: string, path: string): IWorkspaceFolder {
	return { name, uri: URI.file(path) } as IWorkspaceFolder;
}

function statFor(uri: URI, kind: 'file' | 'dir', children?: IFileStat[]): IFileStat {
	return {
		resource: uri,
		name: uri.path.split('/').pop() ?? '',
		isFile: kind === 'file',
		isDirectory: kind === 'dir',
		isSymbolicLink: false,
		children: kind === 'dir' ? (children ?? []) : undefined,
	} as IFileStat;
}

function fileServiceWith(spec: {
	readonly files?: Record<string, string | Error>;
	readonly dirs?: Record<string, string[]>;
}): IFileService {
	const files = spec.files ?? {};
	const dirs = spec.dirs ?? {};
	return {
		resolve: async (uri: URI) => {
			const path = uri.path;
			if (Object.prototype.hasOwnProperty.call(files, path)) {
				const value = files[path];
				if (value instanceof Error) {
					throw value;
				}
				return statFor(uri, 'file');
			}
			if (Object.prototype.hasOwnProperty.call(dirs, path)) {
				const children = dirs[path]!.map(name => {
					const child = URI.joinPath(uri, name);
					return Object.prototype.hasOwnProperty.call(dirs, child.path)
						? statFor(child, 'dir')
						: statFor(child, 'file');
				});
				return statFor(uri, 'dir', children);
			}
			throw new FileOperationError('not found', FileOperationResult.FILE_NOT_FOUND);
		},
		readFile: async (uri: URI) => {
			const value = files[uri.path];
			if (value instanceof Error) {
				throw value;
			}
			if (typeof value === 'string') {
				return { value: VSBuffer.fromString(value) };
			}
			throw new FileOperationError('not found', FileOperationResult.FILE_NOT_FOUND);
		},
	} as IFileService;
}

suite('CoreAgent workspace skills', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('format returns undefined when there are no skills', () => {
		assert.strictEqual(formatWorkspaceSkillsIndexSection([]), undefined);
	});

	test('format lists name, description, and path without skill bodies', () => {
		const section = formatWorkspaceSkillsIndexSection([
			{ name: 'launch', description: 'Boot the app.', filePath: '.agents/skills/launch/SKILL.md' },
			{ name: 'review', description: '', filePath: '.github/skills/review/SKILL.md' },
		]);
		assert.ok(section);
		assert.match(section, /^# Workspace skills \(index\)/);
		assert.match(section, /read_file/);
		assert.match(section, /- launch: Boot the app\. — `\.agents\/skills\/launch\/SKILL\.md`/);
		assert.match(section, /- review — `\.github\/skills\/review\/SKILL\.md`/);
		assert.doesNotMatch(section, /# Code OSS|# Auditing Code Bloat/);
	});

	test('parseSkillIndexMetadata reads name and description from frontmatter', () => {
		const parsed = parseSkillIndexMetadata(
			'---\nname: launch\ndescription: Boot the app.\n---\n\n# Body that must not be indexed\n',
			'folder-name',
		);
		assert.deepStrictEqual(parsed, { name: 'launch', description: 'Boot the app.' });
	});

	test('parseSkillIndexMetadata falls back to the folder name and truncates long descriptions', () => {
		const long = 'x'.repeat(400);
		const parsed = parseSkillIndexMetadata(`---\ndescription: "${long}"\n---\n`, 'my-skill');
		assert.strictEqual(parsed.name, 'my-skill');
		assert.ok(parsed.description.length <= 200);
		assert.ok(parsed.description.startsWith('x'));
	});

	test('load finds SKILL.md files under default workspace skill folders', async () => {
		const entries = await loadWorkspaceSkills(
			fileServiceWith({
				dirs: {
					'/ws/.agents/skills': ['launch'],
					'/ws/.agents/skills/launch': ['SKILL.md'],
					'/ws/.github/skills': ['review'],
					'/ws/.github/skills/review': ['SKILL.md'],
				},
				files: {
					'/ws/.agents/skills/launch/SKILL.md': '---\nname: launch\ndescription: Boot it.\n---\nbody',
					'/ws/.github/skills/review/SKILL.md': '---\nname: review\ndescription: Review PRs.\n---\nbody',
				},
			}),
			[folder('ws', '/ws')],
			{ warn: () => { } } as unknown as ILogService,
			CancellationToken.None,
		);
		assert.deepStrictEqual(entries, [
			{ name: 'launch', description: 'Boot it.', filePath: '.agents/skills/launch/SKILL.md' },
			{ name: 'review', description: 'Review PRs.', filePath: '.github/skills/review/SKILL.md' },
		] satisfies IWorkspaceSkillIndexEntry[]);
	});

	test('load skips missing folders, empty files, and read errors without throwing', async () => {
		const warnings: string[] = [];
		const entries = await loadWorkspaceSkills(
			fileServiceWith({
				dirs: {
					'/a/.agents/skills': ['ok', 'broken'],
					'/a/.agents/skills/ok': ['SKILL.md'],
					'/a/.agents/skills/broken': ['SKILL.md'],
					'/a/.github/skills': ['empty'],
					'/a/.github/skills/empty': ['SKILL.md'],
				},
				files: {
					'/a/.agents/skills/ok/SKILL.md': '---\nname: ok\ndescription: Good.\n---\n',
					'/a/.agents/skills/broken/SKILL.md': new FileOperationError('is a directory', FileOperationResult.FILE_IS_DIRECTORY),
					'/a/.github/skills/empty/SKILL.md': '   \n',
				},
			}),
			[folder('a', '/a')],
			{ warn: (msg: string) => { warnings.push(String(msg)); } } as ILogService,
			CancellationToken.None,
		);
		assert.deepStrictEqual(entries, [
			{ name: 'ok', description: 'Good.', filePath: '.agents/skills/ok/SKILL.md' },
		]);
		assert.ok(warnings.some(w => /broken\/SKILL\.md/.test(w)));
	});

	test('load keeps the first skill when names collide', async () => {
		const entries = await loadWorkspaceSkills(
			fileServiceWith({
				dirs: {
					'/ws/.agents/skills': ['launch'],
					'/ws/.agents/skills/launch': ['SKILL.md'],
					'/ws/.github/skills': ['launch'],
					'/ws/.github/skills/launch': ['SKILL.md'],
				},
				files: {
					'/ws/.agents/skills/launch/SKILL.md': '---\nname: launch\ndescription: From agents.\n---\n',
					'/ws/.github/skills/launch/SKILL.md': '---\nname: launch\ndescription: From github.\n---\n',
				},
			}),
			[folder('ws', '/ws')],
			{ warn: () => { } } as unknown as ILogService,
			CancellationToken.None,
		);
		assert.deepStrictEqual(entries, [
			{ name: 'launch', description: 'From agents.', filePath: '.agents/skills/launch/SKILL.md' },
		]);
	});

	test('load silently skips cancelled reads', async () => {
		const warnings: string[] = [];
		const entries = await loadWorkspaceSkills(
			fileServiceWith({
				dirs: {
					'/a/.agents/skills': ['x'],
					'/a/.agents/skills/x': ['SKILL.md'],
				},
				files: {
					'/a/.agents/skills/x/SKILL.md': new CancellationError(),
				},
			}),
			[folder('a', '/a')],
			{ warn: (msg: string) => { warnings.push(String(msg)); } } as ILogService,
			CancellationToken.None,
		);
		assert.deepStrictEqual(entries, []);
		assert.strictEqual(warnings.length, 0);
	});

	test('matches a launch skill for a user-facing request', () => {
		const matched = matchingWorkspaceSkills(
			'Remove the login screen from the agents window',
			[
				{ name: 'launch', description: 'Boot the app with playwright.', filePath: '.agents/skills/launch/SKILL.md' },
				{ name: 'review', description: 'Review pull requests.', filePath: '.github/skills/review/SKILL.md' },
			],
		);
		assert.deepStrictEqual(matched.map(skill => skill.name), ['launch']);
	});

	test('does not match unrelated skills on a non-user-facing rename', () => {
		const matched = matchingWorkspaceSkills(
			'Rename foo to bar in a.ts',
			[{ name: 'launch', description: 'Boot the app with playwright.', filePath: '.agents/skills/launch/SKILL.md' }],
		);
		assert.deepStrictEqual(matched, []);
	});
});
