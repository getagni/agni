/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Core Agent launch smoke runner.
 *
 * Validates the launch skill + CUSTOM_LLM_* env path end-to-end:
 * launch Code OSS → attach @playwright/cli → send chat prompt → verify model reply.
 *
 * Usage:
 *   export CUSTOM_LLM_URL='...'
 *   export CUSTOM_LLM_TOKEN='...'
 *   node .agents/skills/launch/scripts/core-agent-smoke.mts
 *
 * Options:
 *   --help
 *   --keep-open          Leave the Code OSS window running after the smoke
 *   --timeout <ms>       Response wait timeout (default 120000)
 *   --workspace <path>   Folder to open (default: temp dir under output)
 *   --prompt <text>      Chat prompt (default: pong probe)
 *   --agents             Launch the Agents window (passes --agents to launch.sh)
 */

import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { setTimeout as delay } from 'node:timers/promises';
import {
	attachToCdp,
	closeSession,
	DEFAULT_AUTOMATION_CODE_ARGS,
	ensureChatReady,
	ensureWorkbenchReady,
	runPlaywright,
	screenshot,
	type PlaywrightSession,
} from './playwrightHelpers.mts';

const scriptDir = import.meta.dirname;
const repoRoot = path.resolve(scriptDir, '..', '..', '..', '..');
const launchScript = path.join(scriptDir, 'launch.sh');
const pasteScript = path.join(scriptDir, 'monaco-paste.sh');
const pw: PlaywrightSession = { repoRoot, sessionName: `cas-${process.pid}` };

interface LaunchInfo {
	pid: number;
	cdpPort: number;
	runDir: string;
	logFile: string;
}

interface Summary {
	ok: boolean;
	prompt: string;
	responseText?: string;
	cdpPort?: number;
	pid?: number;
	error?: string;
	screenshots: string[];
	elapsedMs: number;
}

interface Options {
	help: boolean;
	keepOpen: boolean;
	timeoutMs: number;
	workspace: string | undefined;
	prompt: string;
	agents: boolean;
}

const options = parseArgs(process.argv.slice(2));

if (options.help) {
	printHelp();
	process.exit(0);
}

const started = Date.now();
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const outputDir = path.join(repoRoot, '.build', 'launch-skill', 'smoke', stamp);
const screenshotsDir = path.join(outputDir, 'screenshots');

let launchInfo: LaunchInfo | undefined;
let workspaceDir: string | undefined;

try {
	await main();
} catch (error) {
	const message = error instanceof Error ? error.message : String(error);
	await writeSummary({ ok: false, prompt: options.prompt, error: message, screenshots: [], elapsedMs: Date.now() - started });
	process.exit(1);
}

async function main(): Promise<void> {
	assertCustomLlmEnv();

	await mkdir(screenshotsDir, { recursive: true });
	workspaceDir = options.workspace ?? await mkdtemp(path.join(os.tmpdir(), 'core-agent-smoke-'));

	launchInfo = await launchCode(workspaceDir);
	attachToCdp(pw, launchInfo.cdpPort);

	await ensureWorkbenchReady(pw);
	await shot('after-launch.png');

	await ensureChatReady(pw);
	await runPasteScript(options.prompt);
	runPlaywright(pw, ['press', 'Enter']);
	await shot('after-send.png');

	const responseText = await waitForChatResponse(options.timeoutMs);
	const ok = responseMatchesExpectation(responseText, options.prompt);

	await shot('after-response.png');
	await writeSummary({
		ok,
		prompt: options.prompt,
		responseText,
		cdpPort: launchInfo.cdpPort,
		pid: launchInfo.pid,
		error: ok ? undefined : `Expected a meaningful reply; got: ${JSON.stringify(responseText?.slice(0, 200))}`,
		screenshots: ['after-launch.png', 'after-send.png', 'after-response.png'],
		elapsedMs: Date.now() - started,
	});

	if (!options.keepOpen) {
		cleanup();
	} else {
		console.log(`[smoke] --keep-open: Code OSS PID ${launchInfo.pid}, CDP ${launchInfo.cdpPort}`);
	}

	process.exit(ok ? 0 : 1);
}

function assertCustomLlmEnv(): void {
	if (!process.env.CUSTOM_LLM_URL?.trim() || !process.env.CUSTOM_LLM_TOKEN?.trim()) {
		console.error('[smoke] CUSTOM_LLM_URL and CUSTOM_LLM_TOKEN must be set in the environment.');
		console.error('[smoke] Export them in your shell or: set -a && source .env.local && set +a');
		console.error('[smoke] Do NOT store these in the macOS keychain — Core Agent reads process env only.');
		process.exit(2);
	}
}

async function launchCode(workspace: string): Promise<LaunchInfo> {
	const args: string[] = [];
	if (options.agents) {
		args.push('--agents');
	}
	// Callers pass automation flags after `--` (see DEFAULT_AUTOMATION_CODE_ARGS / playwright-launch-verify rule).
	// Do not bake --skip-welcome into launch.sh — keep the default launcher general-purpose.
	args.push('--', ...DEFAULT_AUTOMATION_CODE_ARGS, workspace);

	console.log(`[smoke] launching: ${launchScript} ${args.join(' ')}`);
	const result = spawnSync(launchScript, args, {
		cwd: repoRoot,
		env: process.env,
		encoding: 'utf8',
	});

	if (result.status !== 0) {
		const stderr = result.stderr?.trim();
		throw new Error(`launch.sh failed (exit ${result.status})${stderr ? `: ${stderr.slice(-2000)}` : ''}`);
	}

	const lines = (result.stdout ?? '').trim().split('\n').filter(Boolean);
	const jsonLine = lines.at(-1);
	if (!jsonLine) {
		throw new Error('launch.sh produced no JSON on stdout');
	}

	const info = JSON.parse(jsonLine) as LaunchInfo;
	if (!info.pid || !info.cdpPort) {
		throw new Error(`launch.sh JSON missing pid/cdpPort: ${jsonLine}`);
	}
	console.log(`[smoke] CDP ready on ${info.cdpPort}, PID ${info.pid}`);
	return info;
}

async function runPasteScript(text: string): Promise<void> {
	const result = spawnSync(pasteScript, [text], {
		cwd: repoRoot,
		env: { ...process.env, PW_SESSION: pw.sessionName, TMPDIR: '/tmp' },
		encoding: 'utf8',
	});
	if (result.status !== 0) {
		throw new Error(`monaco-paste.sh failed: ${(result.stderr || result.stdout || '').trim()}`);
	}
}

async function waitForChatResponse(timeoutMs: number): Promise<string | undefined> {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		const text = readLatestResponseText();
		if (text && text.trim().length > 0) {
			return text;
		}
		await delay(2000);
	}
	return readLatestResponseText();
}

function readLatestResponseText(): string | undefined {
	const js = `(() => {
		const sidebar = document.querySelector('.part.auxiliarybar') ?? document;
		const responses = sidebar.querySelectorAll('.interactive-item-container.interactive-response:not(.chat-response-loading)');
		if (!responses.length) return '';
		const last = responses[responses.length - 1];
		return (last.textContent ?? '').trim();
	})()`;

	try {
		const raw = runPlaywright(pw, ['eval', js]);
		const match = raw.match(/### Result\s*\n([\s\S]*?)\n###/);
		const line = (match ? match[1] : raw).trim();
		try {
			const parsed = JSON.parse(line);
			return typeof parsed === 'string' ? parsed : line;
		} catch {
			return line.replace(/^"|"$/g, '') || undefined;
		}
	} catch {
		return undefined;
	}
}

function responseMatchesExpectation(text: string | undefined, prompt: string): boolean {
	if (!text?.trim()) {
		return false;
	}
	const lower = text.toLowerCase();
	if (/reply with exactly the word pong/i.test(prompt)) {
		return lower.includes('pong');
	}
	// Generic probe: any non-trivial model text counts as success.
	return text.trim().length >= 3;
}

async function shot(name: string): Promise<void> {
	screenshot(pw, path.join(screenshotsDir, name), { persist: true });
}

async function writeSummary(summary: Summary): Promise<void> {
	const file = path.join(outputDir, 'summary.json');
	await writeFile(file, JSON.stringify(summary, null, 2) + '\n', 'utf8');
	console.log(`[smoke] summary: ${file}`);
	console.log(`[smoke] ok=${summary.ok}${summary.error ? ` error=${summary.error}` : ''}`);
}

function cleanup(): void {
	closeSession(pw);
	if (launchInfo?.pid) {
		try {
			process.kill(launchInfo.pid);
		} catch {
			// already dead
		}
	}
	if (launchInfo?.runDir) {
		rm(launchInfo.runDir, { recursive: true, force: true }).catch(() => undefined);
	}
	if (!options.workspace && workspaceDir?.startsWith(os.tmpdir())) {
		rm(workspaceDir, { recursive: true, force: true }).catch(() => undefined);
	}
}

function parseArgs(argv: string[]): Options {
	const opts: Options = {
		help: false,
		keepOpen: false,
		timeoutMs: 120_000,
		workspace: undefined,
		prompt: 'Reply with exactly the word pong and nothing else.',
		agents: false,
	};

	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i]!;
		switch (arg) {
			case '--help':
			case '-h':
				opts.help = true;
				break;
			case '--keep-open':
				opts.keepOpen = true;
				break;
			case '--agents':
				opts.agents = true;
				break;
			case '--timeout':
				opts.timeoutMs = Number(argv[++i]);
				break;
			case '--workspace':
				opts.workspace = path.resolve(argv[++i]!);
				break;
			case '--prompt':
				opts.prompt = argv[++i]!;
				break;
			default:
				throw new Error(`Unknown argument: ${arg}`);
		}
	}
	return opts;
}

function printHelp(): void {
	console.log(`Core Agent launch smoke runner

Usage:
  node .agents/skills/launch/scripts/core-agent-smoke.mts [options]

Requires CUSTOM_LLM_URL and CUSTOM_LLM_TOKEN in the environment.

Options:
  --help                 Show this help
  --keep-open            Leave Code OSS running after the smoke
  --timeout <ms>         Response wait timeout (default 120000)
  --workspace <path>     Folder to open
  --prompt <text>        Chat prompt
  --agents               Launch the Agents window
`);
}
