/* Copyright (c) 2026 Agni. Licensed under the GNU Affero General Public License v3.0. */
import { CancellationError, Resource, FileOperationError, FileOperationResult, FileSystem, FileMetadata } from './contracts.js';
import { readFile, readdir, stat } from 'node:fs/promises';
import { basename } from 'node:path';

async function fileStat(resource: Resource): Promise<FileMetadata> {
	try {
		const info = await stat(resource.fsPath);
		return { resource, name: basename(resource.fsPath), size: info.size, mtime: info.mtimeMs, ctime: info.ctimeMs, etag: `${info.mtimeMs}:${info.size}`, readonly: false, locked: false, executable: !!(info.mode & 0o111), isFile: info.isFile(), isDirectory: info.isDirectory(), isSymbolicLink: info.isSymbolicLink(), children: undefined };
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
			throw new FileOperationError('File not found', FileOperationResult.FILE_NOT_FOUND);
		}
		throw error;
	}
}

export const files: Pick<FileSystem, 'readFile' | 'stat' | 'resolve'> = {
	stat: fileStat,
	resolve: async resource => {
		const info = await fileStat(resource);
		if (info.isDirectory) {
			return { ...info, children: await Promise.all((await readdir(resource.fsPath)).map(name => fileStat(Resource.joinPath(resource, name)))) };
		}
		return info;
	},
	readFile: async (resource, _options, token) => {
		if (token?.isCancellationRequested) { throw new CancellationError(); }
		const info = await fileStat(resource);
		const value = await readFile(resource.fsPath);
		if (token?.isCancellationRequested) { throw new CancellationError(); }
		return { ...info, value };
	},
};
