/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * E2E: Core Agent mode picker exposes **Agent** and **Plan**.
 *
 * Quick start (credentials in .env.local):
 *   npm run smoke:mode-picker
 *
 * Debug (keeps artifacts, optional live window):
 *   npm run smoke:mode-picker -- --debug --keep-open
 *
 * What this script does (each step is a function below):
 *   1. launch.sh  → Code OSS with CUSTOM_LLM_* (no keychain)
 *   2. attach CDP → @playwright/cli session
 *   3. open chat  → show panel once if hidden, click input to focus (NOT ⌃⌘I again)
 *   4. open picker→ click "Set Agent" or press ⌘. (NOT Open Chat)
 *   5. assert     → rows include Agent + Plan
 *   6. write      → summary.json + screenshots under .build/launch-skill/mode-picker/
 */

import { spawnSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { setTimeout as delay } from 'node:timers/promises';
import {
	attachToCdp,
	chatOpenKey,
	closeSession,
	evalJs,
	focusChatInput,
	isChatInputVisible,
	openModePicker,
	modePickerKey,
	parseEvalValue,
	readActionWidgetLabels,
	runPlaywright,
	screenshot,
	type PlaywrightSession,
} from './playwrightHelpers.mts';

// --- paths & session ---------------------------------------------------------

const scriptDir = import.meta.dirname;
const repoRoot = path.resolve(scriptDir, '..', '..', '..', '..');
const launchScript = path.join(scriptDir, 'launch.sh');
const artifactsBase = path.join(repoRoot, '.build', 'launch-skill', 'mode-picker');

const options = parseArgs(process.argv.slice(2));
const pw: PlaywrightSession = { repoRoot, sessionName: `mps-${process.pid}` };
const started = Date.now();
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const outputDir = path.join(artifactsBase, stamp);
const screenshotsDir = path.join(outputDir, 'screenshots');
const debugDir = path.join(outputDir, 'debug');

let launchInfo: LaunchInfo | undefined;
let workspaceDir: string | undefined;

// --- main flow ---------------------------------------------------------------

try {
	await main();
} catch (error) {
	const message = error instanceof Error ? error.message : String(error);
	await writeSummary({ ok: false, modes: [], error: message, screenshots: [], elapsedMs: Date.now() - started });
	process.exit(1);
}

async function main(): Promise<void> {
	assertCustomLlmEnv();
	await mkdirp(screenshotsDir);
	if (options.debug) {
		await mkdirp(debugDir);
	}

	// Step 1: launch Code OSS (launch.sh handles keychain-safe flags).
	workspaceDir = await mkdtemp(path.join(os.tmpdir(), 'mode-picker-smoke-'));
	launchInfo = await launchCode(workspaceDir);
	log(`launched PID ${launchInfo.pid}, CDP ${launchInfo.cdpPort}`);

	// Step 2: attach Playwright to the renderer CDP port.
	attachToCdp(pw, launchInfo.cdpPort);
	await settleWorkbench();
	await shot('after-launch.png');

	// Step 3: ensure chat panel is visible and input is focused (without toggling it closed).
	await ensureChatReady();
	await shot('chat-focused.png');

	// Step 4: open the mode picker and collect dropdown labels.
	const modes = await readModePickerModes();
	if (options.debug) {
		await dumpDebugArtifacts(modes);
	}

	// Step 5: assert Agent + Plan are offered.
	const ok = hasAgentAndPlan(modes);
	await shot('mode-picker-open.png');

	await writeSummary({
		ok,
		modes,
		error: ok ? undefined : `Expected Agent + Plan in picker; got: ${JSON.stringify(modes)}`,
		screenshots: ['after-launch.png', 'chat-focused.png', 'mode-picker-open.png'],
		elapsedMs: Date.now() - started,
	});

	if (!options.keepOpen) {
		cleanup();
	} else {
		log(`--keep-open: Code OSS PID ${launchInfo.pid}, CDP ${launchInfo.cdpPort}, artifacts ${outputDir}`);
	}

	process.exit(ok ? 0 : 1);
}

// --- launch ------------------------------------------------------------------

interface LaunchInfo {
	pid: number;
	cdpPort: number;
	runDir: string;
}

function assertCustomLlmEnv(): void {
	if (!process.env.CUSTOM_LLM_URL?.trim() || !process.env.CUSTOM_LLM_TOKEN?.trim()) {
		console.error('[mode-picker] Missing CUSTOM_LLM_URL / CUSTOM_LLM_TOKEN.');
		console.error('[mode-picker] Run:  set -a && source .env.local && set +a');
		process.exit(2);
	}
}

async function launchCode(workspace: string): Promise<LaunchInfo> {
	// launch.sh default = fresh profile + in-memory secrets + no auth extensions.
	const codeArgs = ['--disable-workspace-trust', '--skip-welcome', '--skip-release-notes', workspace];
	const args = ['--', ...codeArgs];
	log(`spawn: ${launchScript} ${args.join(' ')}`);

	const result = spawnSync(launchScript, args, { cwd: repoRoot, env: process.env, encoding: 'utf8' });
	if (result.status !== 0) {
		throw new Error(`launch.sh failed: ${(result.stderr || result.stdout || '').slice(-2000)}`);
	}

	const jsonLine = (result.stdout ?? '').trim().split('\n').filter(Boolean).at(-1);
	if (!jsonLine) {
		throw new Error('launch.sh produced no JSON on stdout');
	}
	return JSON.parse(jsonLine) as LaunchInfo;
}

// --- playwright UI helpers ---------------------------------------------------

async function settleWorkbench(): Promise<void> {
	// Confirm we attached to a real workbench target (not about:blank).
	runPlaywright(pw, ['tab-list']);
	await delay(2500);
}

/**
 * Show the chat panel if hidden, then click the input to focus it.
 * Never press Open Chat (⌃⌘I) when the panel is already visible — that toggles it closed.
 */
async function ensureChatReady(): Promise<void> {
	if (!isChatInputVisible(pw)) {
		log('chat panel hidden — opening with Open Chat (⌃⌘I)');
		runPlaywright(pw, ['press', chatOpenKey()]);
		await delay(1200);
	}
	focusChatInput(pw);
	await delay(400);
}

async function readModePickerModes(): Promise<string[]> {
	// Widen the auxiliary bar so the mode picker isn't icon-only.
	evalJs(pw, `(() => {
		const aux = document.querySelector('.part.auxiliarybar');
		if (aux instanceof HTMLElement) aux.style.width = '560px';
	})()`);
	await delay(500);

	// Click the input so ChatContextKeys.inChatInput is set (required for ⌘.).
	focusChatInput(pw);
	await delay(400);

	// Open the Agent/Plan mode picker — NOT Open Chat (⌃⌘I).
	const opened = openModePicker(pw);
	if (!opened) {
		log('mode picker button click failed — trying ⌘.');
		runPlaywright(pw, ['press', modePickerKey()]);
	}
	await delay(600);

	let rows = await pollActionWidgetRows();
	if (rows.length === 0) {
		focusChatInput(pw);
		await delay(300);
		runPlaywright(pw, ['press', modePickerKey()]);
		rows = await pollActionWidgetRows();
	}

	return rows;
}

/** Poll the floating action widget until rows appear or timeout. */
async function pollActionWidgetRows(maxAttempts = 10, intervalMs = 400): Promise<string[]> {
	for (let i = 0; i < maxAttempts; i++) {
		const labels = readActionWidgetLabels(pw);
		if (labels.length > 0) {
			return labels;
		}
		await delay(intervalMs);
	}
	return [];
}

function hasAgentAndPlan(modes: string[]): boolean {
	const normalized = modes.map(m => m.toLowerCase());
	return normalized.some(m => /\bagent\b/.test(m)) && normalized.some(m => /\bplan\b/.test(m));
}

// --- debug artifacts (--debug) ------------------------------------------------

async function dumpDebugArtifacts(modes: string[]): Promise<void> {
	log('writing debug artifacts…');

	writeFileSync(path.join(debugDir, 'tab-list.txt'), runPlaywright(pw, ['tab-list']) + '\n', 'utf8');
	writeFileSync(path.join(debugDir, 'snapshot.txt'), runPlaywright(pw, ['snapshot']) + '\n', 'utf8');

	const pickerState = evalJs(pw, `(() => JSON.stringify({
		currentLabel: document.querySelector('.chat-mode-picker-item .chat-input-picker-label')?.textContent?.trim() ?? null,
		pickerButtons: Array.from(document.querySelectorAll('.chat-mode-picker-item .action-label')).map(el => el.textContent?.trim()),
		actionWidgetRows: Array.from(document.querySelectorAll('.action-widget .monaco-list-row')).map(r => r.textContent?.trim()),
		tipText: document.querySelector('.part.auxiliarybar')?.textContent?.includes('Plan agent') ?? false,
	}))()`);
	writeFileSync(path.join(debugDir, 'picker-state.json'), JSON.stringify(parseEvalValue(pickerState), null, 2) + '\n', 'utf8');
	writeFileSync(path.join(debugDir, 'modes-found.json'), JSON.stringify(modes, null, 2) + '\n', 'utf8');

	log(`debug artifacts → ${debugDir}`);
}

// --- artifacts & cleanup -----------------------------------------------------

async function shot(name: string): Promise<void> {
	screenshot(pw, path.join(screenshotsDir, name));
}

async function writeSummary(summary: Summary): Promise<void> {
	const file = path.join(outputDir, 'summary.json');
	await writeFile(file, JSON.stringify(summary, null, 2) + '\n', 'utf8');
	log(`summary → ${file}`);
	log(`modes=${JSON.stringify(summary.modes)} ok=${summary.ok}`);
	if (summary.error) {
		console.error(`[mode-picker] ${summary.error}`);
	}
}

function cleanup(): void {
	closeSession(pw);
	if (launchInfo?.pid) {
		try { process.kill(launchInfo.pid); } catch { /* already dead */ }
	}
	if (launchInfo?.runDir) {
		rm(launchInfo.runDir, { recursive: true, force: true }).catch(() => undefined);
	}
	if (workspaceDir?.startsWith(os.tmpdir())) {
		rm(workspaceDir, { recursive: true, force: true }).catch(() => undefined);
	}
}

// --- cli ---------------------------------------------------------------------

interface Summary {
	ok: boolean;
	modes: string[];
	error?: string;
	screenshots: string[];
	elapsedMs: number;
}

interface Options {
	debug: boolean;
	keepOpen: boolean;
	help: boolean;
}

function parseArgs(argv: string[]): Options {
	const opts: Options = { debug: false, keepOpen: false, help: false };
	for (const arg of argv) {
		switch (arg) {
			case '--help':
			case '-h': opts.help = true; break;
			case '--debug': opts.debug = true; break;
			case '--keep-open': opts.keepOpen = true; break;
			default: throw new Error(`Unknown argument: ${arg}`);
		}
	}
	if (opts.help) {
		console.log(`Usage: npm run smoke:mode-picker [-- --debug] [--keep-open]

Verifies the chat mode picker lists Agent and Plan for Core Agent.

Options:
  --debug      Save tab-list, snapshot, picker-state under debug/ in the run folder
  --keep-open  Leave Code OSS running after the test (for manual inspection)
  --help       Show this help
`);
		process.exit(0);
	}
	return opts;
}

function log(msg: string): void {
	console.log(`[mode-picker] ${msg}`);
}

async function mkdirp(dir: string): Promise<void> {
	const { mkdir } = await import('node:fs/promises');
	await mkdir(dir, { recursive: true });
}
