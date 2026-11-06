// Copyright (c) 2026 Agni. Licensed under the GNU Affero General Public License v3.0.
import { spawn } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const run = (command, args) => new Promise((resolveRun, reject) => {
	const child = spawn(command, args, { cwd: root, stdio: 'inherit', env: { ...process.env, CORE_AGENT_WORKSPACE: process.env.CORE_AGENT_WORKSPACE || process.env.INIT_CWD || process.cwd() } });
	child.on('error', reject);
	child.on('exit', code => code === 0 ? resolveRun() : reject(new Error(`${command} exited with ${code}`)));
});
await run(process.execPath, ['scripts/build.mjs']);
await run('npm', ['exec', '--', 'tauri', ...(process.argv[2] === 'build' ? ['build', '--bundles', 'app'] : ['dev'])]);
