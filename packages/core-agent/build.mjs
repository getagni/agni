// Copyright (c) Microsoft Corporation. Licensed under the MIT License.
import { build } from 'esbuild';
import { writeFile, chmod } from 'node:fs/promises';
const result = await build({
	entryPoints: ['src/cli.ts', 'src/index.ts'],
	outdir: 'dist', bundle: true, splitting: true, format: 'esm', platform: 'node',
	target: 'node22', metafile: true, minify: true,
	tsconfig: './tsconfig.json',
});
await writeFile('dist/metafile.json', JSON.stringify(result.metafile, null, 2));
await chmod('dist/cli.js', 0o755);
await build({
	entryPoints: ['test/unit/*.test.ts'], outdir: '.test-build', bundle: true,
	format: 'esm', platform: 'node', target: 'node22', tsconfig: './tsconfig.json',
});
