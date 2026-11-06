#!/usr/bin/env node
/* Copyright (c) 2026 Agni. Licensed under the GNU Affero General Public License v3.0. */
const args = process.argv.slice(2);
if (args.includes('--help') || args.includes('-h')) {
	console.log('agni [--cwd PATH] [--model MODEL] [--read-only] [--autopilot] [--no-web-search] --prompt PROMPT\n--swebench-instance PATH.json [--swebench-output PATH.json] [--timeout-ms N] runs SWE-bench task instances headlessly and emits prediction records. Failed agent runs exit nonzero; ready_for_evaluation is not a benchmark pass.\n--check-startup measures module readiness without model or workspace I/O.\nUses CUSTOM_LLM_URL and CUSTOM_LLM_TOKEN. Run with px0 -agent "agni --prompt {prompt}".');
} else if (args.includes('--version')) {
	console.log('agni 0.1.0');
} else {
	const { main } = await import('./nodeHost.js');
	await main(args);
}

export { };
