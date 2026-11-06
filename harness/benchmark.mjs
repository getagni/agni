// Copyright (c) 2026 Agni. Licensed under the GNU Affero General Public License v3.0.
import { spawnSync } from 'node:child_process';
const samples = [];
for (let i = 0; i < 25; i++) {
	const started = performance.now();
	const run = spawnSync(process.execPath, ['dist/cli.js', '--check-startup'], { encoding: 'utf8' });
	if (run.status !== 0) { throw new Error(run.stderr); }
	samples.push({ ...JSON.parse(run.stdout), wallMs: performance.now() - started });
}
const percentile = (key, p) => samples.map(s => s[key]).sort((a, b) => a - b)[Math.floor((samples.length - 1) * p)];
console.log(JSON.stringify({ runs: samples.length, readyMedianMs: percentile('readyMs', .5), readyP95Ms: percentile('readyMs', .95), processMedianMs: percentile('wallMs', .5), rssMedianMiB: percentile('rss', .5) / 1024 / 1024 }, null, 2));
