/* Copyright (c) 2026 Agni. Licensed under the GNU Affero General Public License v3.0. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { buildSweBenchPrompt, collectModelPatch, loadSweBenchInstances, prepareSweBenchCheckout, runSweBenchInstance, type ISweBenchInstance } from '../../src/benchmark/sweBenchAdapter.js';
import type { ICoreAgentHarnessResult } from '../../src/harness/coreAgentHarnessRuntime.js';
import { CoreAgentHarnessStopReason } from '../../src/harness/coreAgentHarnessTypes.js';

function git(cwd: string, ...args: string[]) {
	const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8' });
	if (r.status !== 0) { throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`); }
	return r.stdout;
}

async function makeRepo(): Promise<string> {
	const dir = await mkdtemp(join(tmpdir(), 'swe-bench-'));
	await writeFile(join(dir, 'app.py'), 'def add(a, b):\n    return a - b\n');
	await writeFile(join(dir, 'test_app.py'), 'from app import add\n\ndef test_add():\n    assert add(2, 3) == 5\n');
	git(dir, 'init', '-q');
	git(dir, 'config', 'user.email', 'test@example.com');
	git(dir, 'config', 'user.name', 'Test');
	git(dir, 'add', '-A');
	git(dir, 'commit', '-q', '-m', 'init');
	return dir;
}

test('buildSweBenchPrompt embeds repo, commit, and problem statement', () => {
	const instance: ISweBenchInstance = { instance_id: 'foo/bar-123', repo: 'foo/bar', base_commit: 'abc123', problem_statement: 'add returns wrong result' };
	const prompt = buildSweBenchPrompt(instance);
	assert.ok(prompt.includes('foo/bar'));
	assert.ok(prompt.includes('abc123'));
	assert.ok(prompt.includes('add returns wrong result'));
	assert.ok(prompt.includes('Do not ask questions'));
});

test('collectModelPatch captures working-tree edits', async () => {
	const dir = await makeRepo();
	try {
		await writeFile(join(dir, 'app.py'), 'def add(a, b):\n    return a + b\n');
		const patch = collectModelPatch(dir);
		assert.ok(patch.includes('diff --git'));
		assert.ok(patch.includes('-    return a - b'));
		assert.ok(patch.includes('+    return a + b'));
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test('collectModelPatch includes brand-new untracked files', async () => {
	const dir = await makeRepo();
	try {
		// A new file the agent created — `git diff HEAD` would omit this entirely.
		await writeFile(join(dir, 'new_module.py'), 'def helper():\n    return 42\n');
		const patch = collectModelPatch(dir);
		assert.ok(patch.includes('diff --git'));
		assert.ok(patch.includes('new_module.py'));
		assert.ok(patch.includes('+def helper():'));
		// Capture must be repeatable and leave the index clean.
		const again = collectModelPatch(dir);
		assert.ok(again.includes('new_module.py'));
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test('prepareSweBenchCheckout rejects a checkout that is not at base_commit', async () => {
	const dir = await makeRepo();
	try {
		// Make a second commit so HEAD != the original base.
		await writeFile(join(dir, 'app.py'), 'def add(a, b):\n    return a + b\n');
		git(dir, 'add', '-A');
		git(dir, 'commit', '-q', '-m', 'second');
		const base = git(dir, 'rev-parse', 'HEAD~1').trim();
		assert.throws(() => prepareSweBenchCheckout(dir, base, false), /does not match base_commit/);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test('prepareSweBenchCheckout resets a dirty tree back to base_commit and verifies it', async () => {
	const dir = await makeRepo();
	try {
		const base = git(dir, 'rev-parse', 'HEAD').trim();
		// Simulate leftovers from a previous instance: edit + an untracked file.
		await writeFile(join(dir, 'app.py'), 'garbage\n');
		await writeFile(join(dir, 'leftover.txt'), 'noise\n');
		const prepared = prepareSweBenchCheckout(dir, base, true);
		assert.equal(prepared.head, base);
		// Working tree must be clean of the contamination.
		const status = git(dir, 'status', '--porcelain').trim();
		assert.equal(status, '');
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test('runSweBenchInstance isolates instances: second run starts from a clean base', async () => {
	const dir = await makeRepo();
	try {
		const base = git(dir, 'rev-parse', 'HEAD').trim();
		const instance: ISweBenchInstance = { instance_id: 'foo/bar-123', repo: 'foo/bar', base_commit: base, problem_statement: 'Fix add.' };
		let runCount = 0;
		const fakeSession = () => ({
			run: async () => {
				runCount += 1;
				if (runCount === 1) {
					// First instance leaves edits + a new file behind (contamination).
					await writeFile(join(dir, 'app.py'), 'def add(a, b):\n    return a + b\n');
					await writeFile(join(dir, 'leftover.py'), 'x = 1\n');
				}
				return { structuredOutcome: { stopReason: CoreAgentHarnessStopReason.Completed } as never };
			},
			cancel: () => {},
		});
		await runSweBenchInstance({ cwd: dir, instance, model: 'm', createSession: fakeSession });
		await runSweBenchInstance({ cwd: dir, instance, model: 'm', createSession: fakeSession });
		// After the second (isolated) run, the first instance's leftover file must be gone.
		const status = git(dir, 'status', '--porcelain').trim();
		assert.equal(status, '', `expected clean tree, got: ${status}`);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test('runSweBenchInstance produces a prediction with the patch and completed reason', async () => {
	const dir = await makeRepo();
	try {
		const instance: ISweBenchInstance = { instance_id: 'foo/bar-123', repo: 'foo/bar', base_commit: 'HEAD', problem_statement: 'Fix add.' };
		const mockResult: ICoreAgentHarnessResult = { structuredOutcome: { stopReason: CoreAgentHarnessStopReason.CompletedVerified } as never };
		const fakeSession = () => ({
			// Simulate the agent editing the file during the run, before the patch is collected.
			run: async () => {
				await writeFile(join(dir, 'app.py'), 'def add(a, b):\n    return a + b\n');
				return mockResult;
			},
			cancel: () => {},
		});
		const prediction = await runSweBenchInstance({ cwd: dir, instance, model: 'test-model', createSession: fakeSession });
		assert.equal(prediction.instance_id, 'foo/bar-123');
		assert.equal(prediction.model_name_or_path, 'test-model');
		assert.equal(prediction.stop_reason, CoreAgentHarnessStopReason.CompletedVerified);
		assert.equal(prediction.run_status, 'ready_for_evaluation');
		assert.ok(prediction.model_patch.length > 0);
		assert.ok(prediction.model_patch.includes('return a + b'));
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test('runSweBenchInstance marks a circuit-breaker run failed even when it produced a patch', async () => {
	const dir = await makeRepo();
	try {
		const instance: ISweBenchInstance = { instance_id: 'foo/bar-123', repo: 'foo/bar', base_commit: 'HEAD', problem_statement: 'Fix add.' };
		const fakeSession = () => ({
			run: async () => {
				await writeFile(join(dir, 'app.py'), 'def add(a, b):\n    return a + b\n');
				return { structuredOutcome: { stopReason: CoreAgentHarnessStopReason.CircuitBreaker } as never };
			},
			cancel: () => {},
		});
		const prediction = await runSweBenchInstance({ cwd: dir, instance, model: 'm', createSession: fakeSession });
		assert.ok(prediction.model_patch.length > 0);
		assert.equal(prediction.stop_reason, CoreAgentHarnessStopReason.CircuitBreaker);
		assert.equal(prediction.run_status, 'failed');
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test('runSweBenchInstance does not treat completion without a patch as ready for evaluation', async () => {
	const dir = await makeRepo();
	try {
		const instance: ISweBenchInstance = { instance_id: 'foo/bar-123', repo: 'foo/bar', base_commit: 'HEAD', problem_statement: 'Fix add.' };
		const fakeSession = () => ({ run: async () => ({ structuredOutcome: { stopReason: CoreAgentHarnessStopReason.CompletedVerified } as never }), cancel: () => {} });
		const prediction = await runSweBenchInstance({ cwd: dir, instance, model: 'm', createSession: fakeSession });
		assert.equal(prediction.model_patch, '');
		assert.equal(prediction.run_status, 'failed');
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test('runSweBenchInstance cancels after timeout and flags cancelled', async () => {
	const dir = await makeRepo();
	try {
		const instance: ISweBenchInstance = { instance_id: 'x/y-1', repo: 'x/y', base_commit: 'HEAD', problem_statement: 'p' };
		let cancelled = false;
		const fakeSession = () => ({
			run: async () => {
				// Emulate a long run; the timer should fire before this resolves.
				await new Promise<void>(resolve => setTimeout(resolve, 200));
				return { structuredOutcome: { stopReason: CoreAgentHarnessStopReason.CompletedVerified } as never };
			},
			cancel: () => { cancelled = true; },
		});
		const prediction = await runSweBenchInstance({ cwd: dir, instance, model: 'm', timeoutMs: 20, createSession: fakeSession });
		assert.equal(cancelled, true);
		assert.equal(prediction.cancelled, true);
		assert.equal(prediction.run_status, 'failed');
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test('runSweBenchInstance read-only produces empty patch', async () => {
	const dir = await makeRepo();
	try {
		const instance: ISweBenchInstance = { instance_id: 'x/y-2', repo: 'x/y', base_commit: 'HEAD', problem_statement: 'p' };
		const fakeSession = () => ({ run: async () => ({ structuredOutcome: { stopReason: CoreAgentHarnessStopReason.Completed } as never }), cancel: () => {} });
		const prediction = await runSweBenchInstance({ cwd: dir, instance, model: 'm', readOnly: true, createSession: fakeSession });
		assert.equal(prediction.model_patch, '');
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test('loadSweBenchInstances accepts single and array forms', async () => {
	const dir = await mkdtemp(join(tmpdir(), 'swe-bench-'));
	try {
		const single = join(dir, 'one.json');
		const multi = join(dir, 'multi.json');
		await writeFile(single, JSON.stringify({ instance_id: 'a/b-1', repo: 'a/b', base_commit: 'c1', problem_statement: 'ps1' }));
		await writeFile(multi, JSON.stringify([
			{ instance_id: 'a/b-2', repo: 'a/b', base_commit: 'c2', problem_statement: 'ps2' },
			{ instance_id: 'a/b-3', repo: 'a/b', base_commit: 'c3', problem_statement: 'ps3' },
		]));
		const one = await loadSweBenchInstances(single);
		assert.equal(one.length, 1);
		assert.equal(one[0].instance_id, 'a/b-1');
		const many = await loadSweBenchInstances(multi);
		assert.equal(many.length, 2);
		assert.equal(many[1].instance_id, 'a/b-3');
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test('loadSweBenchInstances rejects missing fields', async () => {
	const dir = await mkdtemp(join(tmpdir(), 'swe-bench-'));
	try {
		const bad = join(dir, 'bad.json');
		await writeFile(bad, JSON.stringify({ instance_id: 'a/b-1' }));
		await assert.rejects(loadSweBenchInstances(bad), /missing instance_id or problem_statement/);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});
