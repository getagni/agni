/* Copyright (c) 2026 Agni. Licensed under the GNU Affero General Public License v3.0. */
import { randomUUID } from 'node:crypto';
import { relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { load } from 'js-yaml';

/** Host contracts shared by the harness, native tools, and desktop. No editor services. */
export interface Disposable { dispose(): void }
export interface CancellationToken {
	readonly isCancellationRequested: boolean;
	onCancellationRequested(listener: () => void): Disposable;
}
export const CancellationToken = {
	None: { isCancellationRequested: false, onCancellationRequested: () => ({ dispose() {} }) } satisfies CancellationToken,
};
export class CancellationTokenSource {
	private readonly controller = new AbortController();
	private readonly listeners = new Set<() => void>();
	readonly token: CancellationToken;
	constructor() {
		const signal = this.controller.signal;
		this.token = {
			get isCancellationRequested() { return signal.aborted; },
			onCancellationRequested: listener => {
				if (signal.aborted) {
					let active = true;
					queueMicrotask(() => { if (active) { listener(); } });
					return { dispose: () => { active = false; } };
				}
				this.listeners.add(listener);
				return { dispose: () => { this.listeners.delete(listener); } };
			},
		};
	}
	cancel(): void {
		if (this.controller.signal.aborted) { return; }
		this.controller.abort();
		for (const listener of this.listeners) { listener(); }
		this.listeners.clear();
	}
	dispose(): void { this.listeners.clear(); }
}
export class CancellationError extends Error { constructor() { super('Cancelled'); this.name = 'CancellationError'; } }
export function isCancellationError(error: unknown): boolean { return error instanceof CancellationError || error instanceof Error && error.name === 'AbortError'; }

/** URL-backed resource identifiers for local files and persistent sessions. */
export class Resource {
	private constructor(private readonly url: URL) {}
	static file(path: string): Resource { return new Resource(pathToFileURL(resolve(path))); }
	static parse(value: string): Resource { return new Resource(new URL(value)); }
	static from(value: { scheme: string; path: string; authority?: string }): Resource {
		const url = new URL(`${value.scheme}://${value.authority || ''}/`); url.pathname = value.path; return new Resource(url);
	}
	static joinPath(base: Resource, ...paths: string[]): Resource { return Resource.file(resolve(base.fsPath, ...paths)); }
	get fsPath(): string { return fileURLToPath(this.url); }
	get path(): string { return decodeURIComponent(this.url.pathname); }
	get authority(): string { return this.url.host; }
	get scheme(): string { return this.url.protocol.slice(0, -1); }
	toString(): string { return this.url.href; }
}
export function relativePath(base: Resource, target: Resource): string | undefined { return base.scheme === target.scheme ? relative(base.fsPath, target.fsPath).replaceAll('\\', '/') : undefined; }
export class WorkspaceFolder {
	readonly uri: Resource;
	readonly name: string;
	readonly index: number;
	constructor(value: { uri: Resource; name: string; index: number }) { this.uri = value.uri; this.name = value.name; this.index = value.index; }
}
export interface Logger { info(...values: unknown[]): void; warn(...values: unknown[]): void; error(...values: unknown[]): void }
export interface FileMetadata {
	resource: Resource; name: string; size: number; mtime: number; ctime: number; etag: string;
	readonly: boolean; locked: boolean; executable: boolean; isFile: boolean; isDirectory: boolean; isSymbolicLink: boolean;
	children?: FileMetadata[];
}
export interface FileSystem {
	stat(resource: Resource): Promise<FileMetadata>;
	resolve(resource: Resource): Promise<FileMetadata>;
	readFile(resource: Resource, options?: undefined, token?: CancellationToken): Promise<FileMetadata & { value: Buffer }>;
}
export enum FileOperationResult { FILE_NOT_FOUND }
export class FileOperationError extends Error { constructor(message: string, readonly fileOperationResult: FileOperationResult) { super(message); } }
export const AGENT_MD_FILENAME = 'AGENTS.md';
export const SKILL_FILENAME = 'SKILL.md';
export function parseFrontMatter(content: string): { getStringValue(key: string): string | undefined } | undefined {
	const match = /^---\s*\r?\n([\s\S]*?)\r?\n---(?:\s|$)/.exec(content);
	if (!match) { return undefined; }
	try {
		const value = load(match[1]) as Record<string, unknown> | undefined;
		return { getStringValue: key => typeof value?.[key] === 'string' ? value[key] : undefined };
	} catch { return undefined; }
}
export const generateUuid = randomUUID;
export function localize(_key: string, message: string, ...args: (string | number)[]): string { return message.replace(/\{(\d+)\}/g, (match, index) => String(args[Number(index)] ?? match)); }

export interface JsonSchema {
	type?: string | string[]; description?: string; properties?: Record<string, JsonSchema>;
	required?: string[]; items?: JsonSchema | JsonSchema[]; enum?: unknown[];
	additionalProperties?: boolean | JsonSchema; minItems?: number; maxItems?: number;
	[key: string]: unknown;
}
// Preserve numeric roles so existing saved desktop conversations still load.
export enum ChatMessageRole { System, User, Assistant }
export interface TextPart { type: 'text'; value: string }
/** Image data attached to a user message. The data field is base64 encoded without a data URL prefix. */
export interface ImagePart { type: 'image'; mimeType: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif'; data: string }
export interface ToolCallPart { type: 'tool_use'; name: string; toolCallId: string; parameters: Record<string, unknown> }
export interface ToolResultPart { type: 'tool_result'; toolCallId: string; value: TextPart[]; isError?: boolean }
export interface ThinkingPart { type: 'thinking'; value: string | string[] }
export type ResponsePart = TextPart | ToolCallPart | ThinkingPart;
export type MessagePart = ResponsePart | ToolResultPart | ImagePart;
export interface AgentImage { mimeType: ImagePart['mimeType']; data: string }
export interface AgentMessage { readonly name?: string; readonly role: ChatMessageRole; readonly content: MessagePart[] }
export interface AgentRequest { sessionResource: Resource; requestId: string; message: string; images?: AgentImage[]; workingDirectory?: Resource }
export interface AgentResult { errorDetails?: { message: string }; metadata?: Record<string, unknown> }
export interface HistoryEntry { request: AgentRequest }
export type AgentProgress = { kind: 'markdownContent'; content: { value: string } } | { kind: 'thinking'; value: string; id: string } | { kind: 'status'; activity?: string };
export interface ModelResponse { stream: AsyncIterable<ResponsePart>; result: Promise<void> }
export interface ToolDefinition {
	id: string; source: { type: 'internal'; label: string }; toolReferenceName: string; displayName: string; modelDescription: string; inputSchema: JsonSchema;
}
export interface ToolInvocation {
	callId: string; toolId: string; parameters: Record<string, unknown>;
	context?: { sessionResource: Resource; workingDirectory?: Resource; recordModelDecision?: (record: IModelDecisionObservation) => void }; chatRequestId?: string; chatStreamToolCallId?: string;
}
export interface IModelDecisionObservation {
	modelName: string; provider: string; input: string; output: string; responseId?: string; responseModel?: string;
	usage?: { inputTokens?: number; outputTokens?: number; totalTokens?: number }; error?: string;
}
export interface ToolTextPart { kind: 'text'; value: string }
export interface ToolResult { content: ToolTextPart[]; toolResultError?: boolean | string; toolResultMessage?: string }
export type CountTokensCallback = (text: string, token?: CancellationToken) => Promise<number>;
export const AskQuestionsToolId = 'askQuestions';
export const ManageTodoListToolToolId = 'manage_todo_list';
export const ReviewPlanToolId = 'reviewPlan';
export const TaskCompleteToolId = 'task_complete';
export const RunSubagentToolId = 'runSubagent';
export const AUTOPILOT_ASK_USER_RESPONSE = 'The user is not available to respond and will review your work later. Work autonomously and make good decisions.';
