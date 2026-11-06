// Copyright (c) 2026 Agni. Licensed under the GNU Affero General Public License v3.0.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

test('standalone bundle contains only package-owned code and declared dependencies', async () => {
	const metadata = JSON.parse(await readFile(new URL('../dist/metafile.json', import.meta.url), 'utf8'));
	const bundled = Object.values(metadata.outputs).flatMap(output => Object.entries(output.inputs).filter(([, value]) => value.bytesInOutput > 0).map(([path]) => path));
	assert.deepEqual(Object.keys(metadata.inputs).filter(path => !path.startsWith('src/') && !path.includes('node_modules/')), []);
	assert.deepEqual(bundled.filter(path => /(?:^|\/)src\/vs\/|extensionsRegistry|chatEntitlementService/.test(path)), []);
	const entry = metadata.outputs['dist/cli.js'];
	assert.ok(entry.bytes < 2048, 'CLI bootstrap should stay small');
	assert.ok(entry.imports.every(item => item.kind === 'dynamic-import'), 'help must not eagerly import the harness');
	const runtime = await import('../dist/index.js');
	assert.equal(typeof runtime.CoreAgentHarness, 'function');
});
