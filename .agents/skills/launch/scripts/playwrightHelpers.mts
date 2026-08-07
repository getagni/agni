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
 */

import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export interface PlaywrightSession {
	repoRoot: string;
	sessionName: string;
}

/** Env vars Playwright CLI needs for reliable attach on macOS. */
export function playwrightEnv(sessionName: string): NodeJS.ProcessEnv {
	return { ...process.env, PW_SESSION: sessionName, TMPDIR: '/tmp' };
}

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

/** True when the chat input is visible (panel open), not merely present in the DOM. */
export function isChatInputVisible(session: PlaywrightSession): boolean {
	const raw = evalJs(session, `(() => {
		const input = document.querySelector('.part.auxiliarybar .new-chat-input-area .native-edit-context, .part.auxiliarybar .native-edit-context');
		if (!(input instanceof HTMLElement)) return false;
		const r = input.getBoundingClientRect();
		return r.width > 0 && r.height > 0;
	})()`);
	return parseEvalValue(raw) === true;
}

/** Focus the chat input by clicking Monaco's native-edit-context — does not toggle the panel. */
export function focusChatInput(session: PlaywrightSession): void {
	const selectors = [
		'.part.auxiliarybar .new-chat-input-area .native-edit-context',
		'.part.auxiliarybar .native-edit-context',
	];
	for (const selector of selectors) {
		try {
			runPlaywright(session, ['click', selector]);
			return;
		} catch { /* try next */ }
	}
	throw new Error('Could not click chat input (native-edit-context not found)');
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

export function screenshot(session: PlaywrightSession, filePath: string): void {
	runPlaywright(session, ['screenshot', `--filename=${filePath}`]);
}

export function closeSession(session: PlaywrightSession): void {
	try {
		runPlaywright(session, ['close']);
	} catch {
		// best effort
	}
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
