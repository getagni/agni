/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { spawn, type ChildProcess } from 'child_process';
import { CancellationToken } from '../../../base/common/cancellation.js';
import { type ICoreAgentRunShellExecuteArgs, type ICoreAgentRunShellExecuteResult, type ICoreAgentRunShellExecutor } from '../common/coreAgentRunShellIpc.js';

const MAX_OUTPUT_BYTES = 80_000;

function appendWithLimit(existing: string, chunk: Buffer, maxBytes: number): string {
	const combined = existing + chunk.toString('utf8');
	if (combined.length <= maxBytes) {
		return combined;
	}
	return combined.slice(combined.length - maxBytes);
}

export class CoreAgentRunShellExecutor implements ICoreAgentRunShellExecutor {

	async execute(args: ICoreAgentRunShellExecuteArgs, token: CancellationToken): Promise<ICoreAgentRunShellExecuteResult> {
		return new Promise<ICoreAgentRunShellExecuteResult>((resolve, reject) => {
			let stdout = '';
			let stderr = '';
			let timedOut = false;
			let settled = false;

			let child: ChildProcess | undefined;

			const timer = setTimeout(() => {
				timedOut = true;
				child?.kill();
			}, args.timeoutMs);

			const cleanup = (cancellationListener?: { dispose(): void }) => {
				clearTimeout(timer);
				cancellationListener?.dispose();
			};

			const finish = (result: ICoreAgentRunShellExecuteResult, cancellationListener?: { dispose(): void }) => {
				if (settled) {
					return;
				}
				settled = true;
				cleanup(cancellationListener);
				resolve(result);
			};

			const fail = (error: Error, cancellationListener?: { dispose(): void }) => {
				if (settled) {
					return;
				}
				settled = true;
				child?.kill();
				cleanup(cancellationListener);
				reject(error);
			};

			const cancellationListener = token.onCancellationRequested(() => {
				child?.kill();
				finish({
					exitCode: 1,
					stdout,
					stderr: appendWithLimit(stderr, Buffer.from('\nCommand cancelled.'), MAX_OUTPUT_BYTES),
					timedOut: false,
				}, cancellationListener);
			});

			try {
				child = spawn(args.commandLine, {
					shell: true,
					cwd: args.cwd,
					env: process.env,
					stdio: ['ignore', 'pipe', 'pipe'],
					windowsHide: true,
				});
			} catch (error) {
				fail(error instanceof Error ? error : new Error(String(error)), cancellationListener);
				return;
			}

			if (!child.stdout || !child.stderr) {
				fail(new Error('Failed to capture shell output streams.'), cancellationListener);
				return;
			}

			child.stdout.on('data', (chunk: Buffer) => {
				stdout = appendWithLimit(stdout, chunk, MAX_OUTPUT_BYTES);
			});
			child.stderr.on('data', (chunk: Buffer) => {
				stderr = appendWithLimit(stderr, chunk, MAX_OUTPUT_BYTES);
			});

			child.on('error', error => {
				fail(error, cancellationListener);
			});

			child.on('close', exitCode => {
				finish({
					exitCode: exitCode ?? 1,
					stdout,
					stderr,
					timedOut,
				}, cancellationListener);
			});
		});
	}
}
