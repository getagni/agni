/* Copyright (c) Microsoft Corporation. Licensed under the MIT License. */
import type { AgentQuestion } from '@core-agent/harness';
export interface Message { id: string; role: 'user' | 'assistant' | 'tool' | 'notice' | 'questions'; text: string; images?: { mimeType: string; data: string }[]; questions?: AgentQuestion[]; answered?: boolean; name?: string; parameters?: object; status?: 'running' | 'done' | 'error' }
export interface Task { id: string; title: string; cwd: string; model: string; readOnly: boolean; status: 'idle' | 'running' | 'stopped' | 'error'; activity?: string; messages: Message[]; updatedAt: number }
export interface DesktopState { tasks: Task[]; projects: string[]; workspace: string; reviewUrl: string; reviewError: string; settings: { endpoint: string; model: string; configured: boolean; telemetry: boolean; webSearchEnabled: boolean; firecrawlUrl: string; firecrawlKeyConfigured: boolean; webSearchStatus: 'unchecked' | 'ready' | 'error'; webSearchMessage: string; contextWindowOverrides: Record<string, number> } }
export interface Connection { endpoint: string; token: string }
