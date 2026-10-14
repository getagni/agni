// Copyright (c) Microsoft Corporation. Licensed under the MIT License.
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, copyFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const source = await mkdtemp(join(tmpdir(), 'core-agent-px0-build-'));
const run = (command, args, cwd) => new Promise((resolveRun, reject) => {
	const child = spawn(command, args, { cwd, stdio: 'inherit' }); child.on('error', reject); child.on('exit', code => code === 0 ? resolveRun() : reject(new Error(`${command} exited with ${code}`)));
});
try {
	await run('git', ['clone', 'https://github.com/px0-ai/px0.git', source], root);
	await run('git', ['checkout', '02db0c7bac764192c0e5cd55e4cbfc7db1a38ac0'], source);
	await run('git', ['apply', join(root, 'packages/core-agent-desktop/px0-embedded.patch')], source);
	await run(process.execPath, ['scripts/build-web.js'], source);
	await run('go', ['build', '-o', join(source, 'px0'), '.'], source);
	await mkdir(join(root, '.build/core-agent-desktop'), { recursive: true });
	await copyFile(join(source, 'px0'), join(root, '.build/core-agent-desktop/px0'));
	console.log('Built pinned px0 for this machine.');
} finally { await rm(source, { recursive: true, force: true }); }
