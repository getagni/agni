/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Shared helpers for launch-skill smoke runners that drive Code OSS via @playwright/cli.
 *
 * Design notes:
 * - Always pass TMPDIR=/tmp so Playwright's Unix socket paths stay short on macOS.
 * - Always pass an explicit -s= session name so parallel launches don't collide.
 * - @playwright/cli eval prints markdown-ish output; use parseEvalValue() to unwrap it.
 * - After attach, always run ensureWorkbenchReady() + ensureChatReady() before clicking chat.
 * - Pass DEFAULT_AUTOMATION_CODE_ARGS after launch.sh's `--` (do not bake into launch.sh).
 */

import { spawnSync } from 'node:child_process';
import { mkdirSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

export interface PlaywrightSession {
	repoRoot: string;
	sessionName: string;
}

/** Env vars Playwright CLI needs for reliable attach on macOS. */
export function playwrightEnv(sessionName: string): NodeJS.ProcessEnv {
	return { ...process.env, PW_SESSION: sessionName, TMPDIR: '/tmp' };
}

/**
 * Extra code.sh args for Playwright / smoke. Pass after launch.sh `--`.
 * Kept out of launch.sh so interactive launches stay general-purpose.
 */
export const DEFAULT_AUTOMATION_CODE_ARGS = [
	'--disable-workspace-trust',
	'--skip-welcome',
	'--skip-release-notes',
] as const;

/** Run one @playwright/cli subcommand; throws with stderr on failure. */
export function runPlaywright(session: PlaywrightSession, args: string[]): string {
	const result = spawnSync(
		'npx',
		['@playwright/cli', `-s=${session.sessionName}`, ...args],
		{ cwd: session.repoRoot, env: playwrightEnv(session.sessionName), encoding: 'utf8' },
	);
	if (result.status !== 0) {
		const detail = (result.stderr || result.stdout || '').trim();
		throw new Error(`@playwright/cli ${args.join(' ')} failed: ${detail.slice(-2000)}`);
	}
	return (result.stdout ?? '').trim();
}

/** evaluate() in the attached workbench page. */
export function evalJs(session: PlaywrightSession, js: string): string {
	return runPlaywright(session, ['eval', js]);
}

/**
 * @playwright/cli eval wraps the return value like:
 *   ### Result
 *   "hello"
 *   ### Ran Playwright code
 * Unwrap to the raw JSON-encoded value (or plain text fallback).
 */
export function parseEvalValue(raw: string): unknown {
	const match = raw.match(/### Result\s*\n([\s\S]*?)\n###/);
	const line = (match ? match[1] : raw).trim();
	try {
		return JSON.parse(line);
	} catch {
		return line.replace(/^"|"$/g, '');
	}
}

export function parseEvalJsonArray(raw: string): string[] {
	const value = parseEvalValue(raw);
	if (Array.isArray(value)) {
		return value.map(String);
	}
	if (typeof value === 'string') {
		try {
			const nested = JSON.parse(value) as unknown;
			if (Array.isArray(nested)) {
				return nested.map(String);
			}
		} catch { /* not JSON */ }
		return value ? [value] : [];
	}
	return [];
}

/**
 * Open Chat (⌃⌘I on macOS). Shows the chat *panel* — do NOT use this to change Agent/Plan mode.
 * Only press when the panel is hidden; pressing again can hide the panel (toggle behavior).
 */
export function chatOpenKey(): string {
	return process.platform === 'darwin' ? 'Control+Meta+i' : 'Control+Alt+i';
}

/** @deprecated Use chatOpenKey — old name was misleading (sounds like focus, actually opens panel). */
export function chatFocusKey(): string {
	return chatOpenKey();
}

/**
 * Dismiss login / onboarding / tip UI that intercepts pointer events.
 * Safe to call repeatedly. Prefer passing --skip-welcome on the launch so the
 * experimental onboarding overlay never mounts; this still clears residual dialogs.
 */
export function dismissBlockingOverlays(session: PlaywrightSession): { clicked: string[]; removedOverlay: boolean } {
	const raw = evalJs(session, `(() => {
		const clicked = [];
		const labels = [
			'Continue without Signing In',
			'Continue without signing in',
			"Don't show again",
			'Skip for now',
			'Skip',
			'Mark Done',
			'Got it',
			'Continue',
		];
		for (const label of labels) {
			for (const el of document.querySelectorAll('button, .monaco-button, a.monaco-button')) {
				const text = (el.textContent || '').replace(/\\s+/g, ' ').trim();
				if (!text) continue;
				if (text === label || text.includes(label)) {
					el.click();
					clicked.push(text);
					break;
				}
			}
		}
		const overlay = document.querySelector('.onboarding-a-overlay');
		let removedOverlay = false;
		if (overlay) {
			overlay.remove();
			removedOverlay = true;
		}
		return JSON.stringify({ clicked, removedOverlay });
	})()`);
	const value = parseEvalValue(raw);
	if (value && typeof value === 'object') {
		const obj = value as { clicked?: string[]; removedOverlay?: boolean };
		return { clicked: obj.clicked ?? [], removedOverlay: !!obj.removedOverlay };
	}
	if (typeof value === 'string') {
		try {
			return JSON.parse(value) as { clicked: string[]; removedOverlay: boolean };
		} catch { /* fall through */ }
	}
	return { clicked: [], removedOverlay: false };
}

/** Prefer the workbench renderer tab when CDP also exposes about:blank. */
export function selectWorkbenchTab(session: PlaywrightSession): void {
	const output = runPlaywright(session, ['tab-list']);
	if (!/about:blank/i.test(output)) {
		return;
	}
	const lines = output.split('\n');
	for (const line of lines) {
		if (/workbench/i.test(line) && !/about:blank/i.test(line)) {
			const indexMatch = line.match(/^\s*(\d+)/) || line.match(/(\d+)\s*[).:]/);
			if (indexMatch?.[1]) {
				runPlaywright(session, ['tab-select', indexMatch[1]]);
				return;
			}
		}
	}
}

/**
 * Post-attach bootstrap: pick workbench tab, dismiss blockers, brief settle.
 * Call this before any click/paste into chat.
 */
export async function ensureWorkbenchReady(session: PlaywrightSession, opts?: { settleMs?: number }): Promise<void> {
	selectWorkbenchTab(session);
	dismissBlockingOverlays(session);
	await delay(400);
	dismissBlockingOverlays(session);
	await delay(opts?.settleMs ?? 800);
}

/** True when the chat input is visible (panel open), not merely present in the DOM. */
export function isChatInputVisible(session: PlaywrightSession): boolean {
	const raw = evalJs(session, `(() => {
		const selectors = [
			'.part.auxiliarybar .new-chat-input-area .native-edit-context',
			'.part.auxiliarybar .native-edit-context',
			'.interactive-input-editor .native-edit-context',
			'.native-edit-context',
		];
		for (const sel of selectors) {
			const input = document.querySelector(sel);
			if (!(input instanceof HTMLElement)) continue;
			const r = input.getBoundingClientRect();
			if (r.width > 0 && r.height > 0) return true;
		}
		return false;
	})()`);
	return parseEvalValue(raw) === true;
}

/** Focus the chat input by clicking Monaco's native-edit-context — does not toggle the panel. */
export function focusChatInput(session: PlaywrightSession): void {
	const selectors = [
		'.part.auxiliarybar .new-chat-input-area .native-edit-context',
		'.part.auxiliarybar .native-edit-context',
		'.interactive-input-editor .native-edit-context',
		'.native-edit-context',
	];
	for (const selector of selectors) {
		try {
			runPlaywright(session, ['click', selector]);
			return;
		} catch { /* try next */ }
	}
	// Overlay may have reappeared between dismiss and click — clear and retry once.
	dismissBlockingOverlays(session);
	for (const selector of selectors) {
		try {
			runPlaywright(session, ['click', selector]);
			return;
		} catch { /* try next */ }
	}
	throw new Error('Could not click chat input (native-edit-context not found or blocked)');
}

/**
 * Show the chat panel if hidden, dismiss blockers, then click the input to focus it.
 * Never presses Open Chat (⌃⌘I) when the panel is already visible — that toggles it closed.
 */
export async function ensureChatReady(session: PlaywrightSession): Promise<void> {
	dismissBlockingOverlays(session);
	if (!isChatInputVisible(session)) {
		runPlaywright(session, ['press', chatOpenKey()]);
		await delay(1200);
		dismissBlockingOverlays(session);
	}
	if (!isChatInputVisible(session)) {
		// Command palette fallback (title can vary slightly by product).
		runPlaywright(session, ['press', process.platform === 'darwin' ? 'Meta+Shift+p' : 'Control+Shift+p']);
		await delay(400);
		runPlaywright(session, ['type', 'View: Open Chat']);
		await delay(300);
		runPlaywright(session, ['press', 'Enter']);
		await delay(1200);
		dismissBlockingOverlays(session);
	}
	focusChatInput(session);
	await delay(300);
}

/** Read visible labels from an open action-widget dropdown (mode picker, model picker, etc.). */
export function readActionWidgetLabels(session: PlaywrightSession): string[] {
	const raw = evalJs(session, `(() => {
		const rows = document.querySelectorAll('.context-view .action-widget .monaco-list-row.action, .action-widget .monaco-list-row.action');
		const labels = Array.from(rows).map(row => {
			const label = row.querySelector('.action-label, .label');
			const text = (label?.textContent ?? row.textContent ?? '').replace(/\\s+/g, ' ').trim();
			return text;
		}).filter(Boolean);
		return JSON.stringify(labels);
	})()`);
	return parseEvalJsonArray(raw);
}

/**
 * Open Agent/Plan mode picker (⌘. on macOS). Requires focus in the chat input.
 * This is NOT the same as Open Chat (⌃⌘I).
 */
export function modePickerKey(): string {
	return process.platform === 'darwin' ? 'Meta+Period' : 'Control+Period';
}

/** Click the "Set Agent" toolbar button to open the mode picker dropdown. */
export function openModePicker(session: PlaywrightSession): boolean {
	try {
		runPlaywright(session, ['click', 'button[aria-label^="Set Agent"]']);
		return true;
	} catch {
		return false;
	}
}

const screenshotsToDelete = new Set<string>();
let screenshotCleanupRegistered = false;

function registerScreenshotCleanup(): void {
	if (screenshotCleanupRegistered) {
		return;
	}
	screenshotCleanupRegistered = true;
	process.on('exit', () => {
		deleteTakenScreenshots();
	});
}

/** Delete screenshots captured without `{ persist: true }`. Safe to call repeatedly. */
export function deleteTakenScreenshots(): void {
	for (const filePath of screenshotsToDelete) {
		try {
			unlinkSync(filePath);
		} catch {
			// already gone
		}
	}
	screenshotsToDelete.clear();
}

export function screenshot(session: PlaywrightSession, filePath: string, options?: { persist?: boolean }): void {
	runPlaywright(session, ['screenshot', `--filename=${filePath}`]);
	if (options?.persist) {
		return;
	}
	screenshotsToDelete.add(path.resolve(filePath));
	registerScreenshotCleanup();
}

export function closeSession(session: PlaywrightSession): void {
	try {
		runPlaywright(session, ['close']);
	} catch {
		// best effort
	}
	deleteTakenScreenshots();
}

/** Write playwright snapshot output for debugging a flaky selector. */
export function saveSnapshot(session: PlaywrightSession, filePath: string): void {
	writeFileSync(filePath, runPlaywright(session, ['snapshot']) + '\n', 'utf8');
}

export function attachToCdp(session: PlaywrightSession, cdpPort: number): void {
	runPlaywright(session, ['attach', `--cdp=http://127.0.0.1:${cdpPort}`]);
}

export function ensureOutputDir(base: string): { outputDir: string; screenshotsDir: string } {
	const stamp = new Date().toISOString().replace(/[:.]/g, '-');
	const outputDir = path.join(base, stamp);
	const screenshotsDir = path.join(outputDir, 'screenshots');
	mkdirSync(screenshotsDir, { recursive: true });
	return { outputDir, screenshotsDir };
}
