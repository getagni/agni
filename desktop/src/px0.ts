/* Copyright (c) 2026 Agni. Licensed under the GNU Affero General Public License v3.0. */
import { spawn, type ChildProcess } from 'node:child_process';
import { createServer, request, type Server } from 'node:http';
import { randomUUID } from 'node:crypto';

/** Isolates px0 from the privileged chat origin and adapts its standalone frame policy. */
export class Px0Pane {
	private child: ChildProcess | undefined;
	private proxy: Server | undefined;
	async stop(): Promise<void> {
		this.proxy?.closeAllConnections();
		this.proxy?.close();
		this.proxy = undefined;
		const child = this.child;
		this.child = undefined;
		if (child && child.exitCode === null) {
			child.kill('SIGTERM');
			await new Promise<void>(resolve => {
				const timer = setTimeout(() => { child.kill('SIGKILL'); resolve(); }, 2000);
				child.once('exit', () => { clearTimeout(timer); resolve(); });
			});
		}
	}
	async start(cwd: string): Promise<string> {
		await this.stop();
		const prefix = `/review/${randomUUID()}`;
		const child = this.child = spawn(process.env.CORE_AGENT_PX0 || 'px0', ['-host', '127.0.0.1', '-port', '0', '-no-open', '-no-agent', '-no-lsp', '-no-update', '-no-telemetry', '-no-color', '-base-path', prefix], { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
		let diagnostics = '';
		child.stderr?.on('data', chunk => { diagnostics = (diagnostics + String(chunk)).slice(-4000); });
		const target = await new Promise<URL>((resolve, reject) => {
			const timer = setTimeout(() => { child.kill(); reject(new Error('px0 took too long to start.')); }, 15000);
			let output = '';
			child.stdout?.on('data', chunk => {
				output += String(chunk);
				const match = output.match(/http:\/\/127\.0\.0\.1:\d+/);
				if (match) { clearTimeout(timer); resolve(new URL(match[0])); }
			});
			child.once('error', error => { clearTimeout(timer); reject(error); });
			child.once('exit', () => { clearTimeout(timer); reject(new Error(diagnostics || 'px0 exited before starting.')); });
		});
		const proxy = this.proxy = createServer((incoming, outgoing) => {
			if (!incoming.url?.startsWith(prefix + '/') && incoming.url !== prefix) { outgoing.writeHead(404).end(); return; }
			const upstream = request(new URL(incoming.url, target), { method: incoming.method, headers: { ...incoming.headers, host: target.host, origin: target.origin } }, response => {
				const headers = { ...response.headers };
				delete headers['x-frame-options'];
				if (typeof headers['content-security-policy'] === 'string') {
					headers['content-security-policy'] = headers['content-security-policy'].replace(/frame-ancestors[^;]*/g, "frame-ancestors tauri://localhost http://tauri.localhost https://tauri.localhost http://127.0.0.1:*");
				}
				outgoing.writeHead(response.statusCode || 502, headers);
				response.pipe(outgoing);
			});
			upstream.on('error', () => { if (!outgoing.headersSent) { outgoing.writeHead(502); } outgoing.end('px0 is unavailable. Reopen the project to retry.'); });
			incoming.pipe(upstream);
		});
		await new Promise<void>(resolve => proxy.listen(0, '127.0.0.1', resolve));
		const address = proxy.address();
		if (!address || typeof address === 'string') { throw new Error('Cannot bind px0 pane.'); }
		return `http://127.0.0.1:${address.port}${prefix}/?coreAgentDesktop=1`;
	}
}
