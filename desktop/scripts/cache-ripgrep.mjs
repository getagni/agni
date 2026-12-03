// Copyright (c) 2026 Agni. Licensed under the GNU Affero General Public License v3.0.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const packageVersion = '1.17.1';
const release = 'v15.0.1';
const name = `ripgrep-${release}-aarch64-apple-darwin.tar.gz`;
const expectedHash = '2fa16464fd8638588a67c7fc172d3c4b57fbdc65dff366e10b0b0e90734628a6';
const lock = JSON.parse(readFileSync(new URL('../../package-lock.json', import.meta.url), 'utf8'));
if (process.platform !== 'darwin' || process.arch !== 'arm64' || lock.packages['node_modules/@vscode/ripgrep']?.version !== packageVersion) {
	throw new Error('The pinned ripgrep archive needs Apple Silicon and the matching @vscode/ripgrep dependency.');
}

// Seed the postinstall cache so npm can install the pinned asset without GitHub's release API.
const cache = join(tmpdir(), `vscode-ripgrep-cache-${packageVersion}`);
const archive = join(cache, name);
const hasExpectedHash = path => createHash('sha256').update(readFileSync(path)).digest('hex') === expectedHash;
if (!existsSync(archive) || !hasExpectedHash(archive)) {
	mkdirSync(cache, { recursive: true });
	const scratch = mkdtempSync(join(cache, 'download-'));
	try {
		const download = join(scratch, name);
		const url = `https://github.com/microsoft/ripgrep-prebuilt/releases/download/${release}/${name}`;
		execFileSync('curl', ['--fail', '--silent', '--show-error', '--location', '--retry', '2', '--max-time', '60', '--output', download, url], { stdio: 'inherit' });
		if (!hasExpectedHash(download)) { throw new Error('Pinned ripgrep archive checksum mismatch.'); }
		renameSync(download, archive);
	} finally {
		rmSync(scratch, { recursive: true, force: true });
	}
}
