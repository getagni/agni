#!/usr/bin/env node
/* Copyright (c) 2026 Agni. Licensed under the GNU Affero General Public License v3.0. */
const args = process.argv.slice(2);
if (args.includes('--help') || args.includes('-h')) {
	console.log(`agni [--cwd PATH] [--model MODEL] [--read-only] [--autopilot] [--no-web-search] --prompt PROMPT

Model setup
  AGNI_LLM_URL    Complete OpenAI-compatible Chat Completions URL
  AGNI_LLM_KEY    API key for that endpoint
  AGNI_LLM_MODEL  Optional default model ID. --model overrides it.

Example
  agni --read-only --cwd ./my-project --prompt 'Explain this codebase'

The CLI runs one turn and stops at an approval question. Use Agni desktop to answer questions interactively.
Set AGNI_JEV_API_KEY separately to opt into OpenRouter shell review.

--swebench-instance PATH.json --disposable-checkout [--swebench-output PATH.json] [--timeout-ms N]
  Run SWE-bench in a disposable checkout. This can discard tracked and untracked changes.
  Failed runs exit nonzero. A ready_for_evaluation result needs an external benchmark run.
--check-startup measures module readiness without model or workspace I/O.
Run with px0 -agent "agni --prompt {prompt}".`);
} else if (args.includes('--version')) {
	console.log('agni 0.1.0');
} else {
	const { main } = await import('./nodeHost.js');
	await main(args);
}

export { };
