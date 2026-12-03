/* Copyright (c) 2026 Agni. Licensed under the GNU Affero General Public License v3.0. */
import { invoke } from '@tauri-apps/api/core';
import { relaunch } from '@tauri-apps/plugin-process';
import { check } from '@tauri-apps/plugin-updater';
import { marked } from 'marked';
import DOMPurify from 'dompurify';
import type { Connection, DesktopState, Task, Message } from './protocol.js';
const element = <T extends HTMLElement = HTMLElement>(id: string): T => document.getElementById(id) as T;
const prompt = element<HTMLTextAreaElement>('prompt');
const messages = element('messages');
const empty = messages.innerHTML;
let connection: Connection;
let state: DesktopState;
let selected = '';
let previousReview = '';
let previousMessages = '';
let previousQuestion = '';
let submitting = false;
let reconnecting = false;
type UploadedImage = { mimeType: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif'; data: string };
let attachedImages: UploadedImage[] = [];
const drafts = new Map<string, string>();
// Messages we've shown optimistically but the server hasn't confirmed yet. Keyed by task id so a stale
// event-stream update (e.g. the empty task broadcast from /tasks) can't wipe the user's message before the
// /send broadcast lands. Cleared once the server's state contains the message.
const expandedProjects = new Set<string>();
let selectedModel = '';
let sidebarHidden = localStorage.getItem('core-agent-sidebar-hidden') === 'true';
const themeKey = 'core-agent-theme';
let lightTheme = localStorage.getItem(themeKey) !== 'dark';
const native = '__TAURI_INTERNALS__' in window;
let version = '';
let updateCheckRunning = false;
let availableVersion = '';
let pendingUpdate: Awaited<ReturnType<typeof check>> = null;
let agniAccount: { uid: string; email: string; displayName: string } | undefined;
let agniLoginPending = false;
const updateCheckInterval = 24 * 60 * 60 * 1000;
const lastUpdateCheckKey = 'core-agent-last-update-check';
const dismissedUpdateKey = 'core-agent-dismissed-update';
async function api<T = Record<string, string>>(path: string, data?: object): Promise<T> {
	const response = await fetch(connection.endpoint + path, { method: data ? 'POST' : 'GET', headers: { 'x-core-agent-token': connection.token, 'content-type': 'application/json' }, body: data ? JSON.stringify(data) : undefined });
	const result = await response.json();
	if (!response.ok) { throw Object.assign(new Error(result.error || `Request failed (${response.status})`), { code: result.code }); }
	return result;
}
async function sendTaskMessage(taskId: string, message: object): Promise<void> {
	const path = `/tasks/${taskId}/send`;
	try { await api(path, message); }
	catch (cause) {
		if (!(cause instanceof Error) || !('code' in cause) || cause.code !== 'DIRTY_PROJECT') { throw cause; }
		if (!window.confirm('This project has uncommitted changes. Allow Agent mode to work in this project for this turn?')) { throw cause; }
		await api(path, { ...message, allowDirty: true });
	}
}
function error(value: unknown): void { element('error').textContent = value instanceof Error ? value.message : String(value); }
function stableVersion(value: string): number[] | undefined {
	const match = value.trim().replace(/^v/i, '').match(/^(\d+)\.(\d+)\.(\d+)(?:\+.*)?$/);
	return match ? match.slice(1, 4).map(Number) : undefined;
}
function isNewerVersion(candidate: string, installed: string): boolean {
	const next = stableVersion(candidate); const current = stableVersion(installed);
	if (!next || !current) { return false; }
	for (let index = 0; index < 3; index++) { if (next[index] !== current[index]) { return next[index] > current[index]; } }
	return false;
}
async function checkForUpdates(): Promise<void> {
	if (updateCheckRunning) { return; }
	updateCheckRunning = true;
	try {
		if (native) {
			pendingUpdate?.close();
			pendingUpdate = null;
			try { pendingUpdate = await check(); } catch { pendingUpdate = null; }
			if (pendingUpdate) {
				localStorage.setItem(lastUpdateCheckKey, String(Date.now()));
				if (localStorage.getItem(dismissedUpdateKey) !== pendingUpdate.version) {
					availableVersion = pendingUpdate.version;
					element('update-message').textContent = `Agni ${pendingUpdate.version} is available`;
					element('open-release').textContent = 'Install';
					element('update-toast').hidden = false;
				} else {
					pendingUpdate.close();
					pendingUpdate = null;
					element('update-toast').hidden = true;
				}
				return;
			}
		}
		const response = await fetch('https://api.github.com/repos/getagni/agni/releases/latest', { headers: { accept: 'application/vnd.github+json' } });
		if (!response.ok) { throw new Error(response.status === 404 ? 'No published releases found.' : `GitHub returned ${response.status}.`); }
		const release = await response.json() as { tag_name?: unknown };
		const tag = typeof release.tag_name === 'string' ? release.tag_name : '';
		localStorage.setItem(lastUpdateCheckKey, String(Date.now()));
		if (isNewerVersion(tag, version)) {
			if (localStorage.getItem(dismissedUpdateKey) !== tag) {
				availableVersion = tag;
				element('update-message').textContent = `Agni ${tag} is available`;
				element('open-release').textContent = 'View release';
				element('update-toast').hidden = false;
			}
		} else {
			element('update-toast').hidden = true;
		}
	} catch { /* Retry after the next 24-hour interval or app launch. */ }
	finally { updateCheckRunning = false; }
}
function scheduleUpdateChecks(): void {
	const checkIfDue = async (): Promise<void> => {
		const lastCheck = Number(localStorage.getItem(lastUpdateCheckKey) || 0);
		if (Date.now() - lastCheck >= updateCheckInterval) { await checkForUpdates(); }
		window.setTimeout(() => { void checkIfDue(); }, updateCheckInterval);
	};
	const lastCheck = Number(localStorage.getItem(lastUpdateCheckKey) || 0);
	window.setTimeout(() => { void checkIfDue(); }, Math.max(0, updateCheckInterval - (Date.now() - lastCheck)));
}
let installing = false;
// Downloads and installs the signed updater package through the Tauri updater, then relaunches.
// On failure the notice restores so the user can still open the release page in a browser.
async function installUpdate(): Promise<void> {
	if (!pendingUpdate || installing) { return; }
	installing = true;
	const message = element('update-message');
	const previousMessage = message.textContent || '';
	const button = element<HTMLButtonElement>('open-release');
	const dismiss = element<HTMLButtonElement>('dismiss-update');
	button.disabled = true;
	dismiss.disabled = true;
	try {
		let downloaded = 0;
		let total = 0;
		await pendingUpdate.downloadAndInstall(event => {
			if (event.event === 'Started') { total = event.data.contentLength || 0; }
			if (event.event === 'Progress') {
				downloaded += event.data.chunkLength;
				message.textContent = total > 0 ? `Downloading… ${Math.round((downloaded / total) * 100)}%` : `Downloading… ${downloaded} bytes`;
			}
		});
		pendingUpdate = null;
		await relaunch();
	} catch (cause) {
		message.textContent = previousMessage;
		button.textContent = pendingUpdate ? 'Install' : 'View release';
		installing = false;
		button.disabled = false;
		dismiss.disabled = false;
		error(cause);
	}
}
function current(): Task | undefined { return state?.tasks.find(task => task.id === selected); }
function modelChoice(): string { return element<HTMLSelectElement>('model-select').value || selectedModel || state.settings.model; }
function renderContextWindowRows(overrides: Record<string, number>): void {
	const container = element('context-window-rows');
	container.replaceChildren();
	for (const [modelId, tokens] of Object.entries(overrides)) { addContextWindowRow(modelId, tokens); }
}
function addContextWindowRow(modelId = '', tokens = 200_000): void {
	const row = document.createElement('div'); row.className = 'context-window-row';
	const modelInput = document.createElement('input'); modelInput.type = 'text'; modelInput.placeholder = 'Model ID (for example z-ai/glm-5.3)'; modelInput.value = modelId; modelInput.setAttribute('aria-label', 'Model ID');
	const tokenInput = document.createElement('input'); tokenInput.type = 'number'; tokenInput.min = '1000'; tokenInput.max = '10000000'; tokenInput.step = '1000'; tokenInput.value = String(tokens); tokenInput.setAttribute('aria-label', 'Context size in tokens');
	const remove = document.createElement('button'); remove.type = 'button'; remove.textContent = 'Remove'; remove.setAttribute('aria-label', 'Remove model context limit'); remove.onclick = () => row.remove();
	row.append(modelInput, tokenInput, remove); element('context-window-rows').append(row);
}
function readContextWindowOverrides(): Record<string, number> {
	const overrides: Record<string, number> = {};
	for (const row of element('context-window-rows').querySelectorAll('.context-window-row')) {
		const inputs = row.querySelectorAll('input'); const modelId = inputs[0]?.value.trim() || ''; const tokens = Number(inputs[1]?.value);
		if (modelId && Number.isSafeInteger(tokens) && tokens >= 1_000 && tokens <= 10_000_000) { overrides[modelId] = tokens; }
	}
	return overrides;
}
function toolSummary(message: Message): string {
	const name = (message.name?.replace(/^coreAgent_/, '').replace(/^core_agent_/, '').replaceAll('_', ' ').replace(/([a-z])([A-Z])/g, '$1 $2') || 'Tool').toLowerCase();
	const parameters = message.parameters as Record<string, unknown> | undefined;
	const target = ['filePath', 'path', 'command', 'query', 'pattern'].map(key => parameters?.[key]).find(value => typeof value === 'string');
	const short = typeof target === 'string' ? ` · ${target.length > 90 ? target.slice(0, 87) + '…' : target}` : '';
	return `${message.status === 'running' ? '◌' : message.status === 'error' ? '!' : '✓'} ${name}${short}`;
}
function toolActivityName(group: Message[]): string {
	const names = new Set(group.map(message => (message.name || '').replace(/^coreAgent_/, '').replace(/^core_agent_/, '').replace(/([a-z])([A-Z])/g, '$1_$2').toLowerCase()));
	const only = (values: string[]): boolean => [...names].every(name => values.includes(name));
	if (only(['read_file', 'list_dir'])) { return 'Read files'; }
	if (only(['read_file', 'list_dir', 'grep_search'])) { return 'Explore files'; }
	if (only(['web_search', 'web_fetch'])) { return 'Search web'; }
	if (only(['replace_string_in_file', 'apply_patch'])) { return 'Edit files'; }
	if (only(['run_shell', 'run_shell_job'])) { return 'Run commands'; }
	return group.length === 1 ? (group[0].name || 'Use tool').replace(/^coreAgent_/, '').replace(/^core_agent_/, '').replaceAll('_', ' ').replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase() : 'Use tools';
}
function toolActivity(group: Message[], openGroups: Set<string>, openTools: Set<string>): HTMLDetailsElement {
	const details = document.createElement('details'); details.className = 'tool-activity'; details.id = `activity-${group[0].id}`; details.open = openGroups.has(details.id);
	const summary = document.createElement('summary');
	const status = document.createElement('span'); status.className = 'activity-status'; status.textContent = group.some(message => message.status === 'error') ? '!' : group.some(message => message.status === 'running') ? '◌' : '✓';
	const name = document.createElement('span'); name.textContent = toolActivityName(group);
	const count = document.createElement('span'); count.className = 'activity-count'; count.textContent = `${group.length} ${group.length === 1 ? 'call' : 'calls'}`;
	summary.append(status, name, count); details.append(summary);
	const entries = document.createElement('div'); entries.className = 'activity-entries';
	for (const message of group) {
		const entry = document.createElement('details'); entry.className = 'tool-entry'; entry.id = message.id; entry.open = openTools.has(message.id);
		const heading = document.createElement('summary'); heading.textContent = toolSummary(message);
		const pre = document.createElement('pre'); pre.textContent = JSON.stringify(message.parameters, null, 2) + (message.text ? '\n\n' + message.text : '');
		entry.append(heading, pre); entries.append(entry);
	}
	details.append(entries); return details;
}
function appendTimelineRange(container: HTMLElement, task: Task, items: Message[], start: number, end: number, openGroups: Set<string>, openTools: Set<string>): void {
	for (let index = start; index < end; index++) {
		const message = items[index];
		if (message.role === 'questions') {
			container.append(questionForm(task, message));
		} else if (message.role === 'tool') {
			const group = [message];
			while (index + 1 < end && items[index + 1]?.role === 'tool') { group.push(items[++index]); }
			container.append(toolActivity(group, openGroups, openTools));
		} else {
			const node = document.createElement('div'); node.className = `message ${message.role}`;
			if (message.role === 'assistant') { node.innerHTML = DOMPurify.sanitize(marked.parse(message.text, { async: false }), { FORBID_TAGS: ['img', 'iframe', 'form', 'input', 'style'] }); }
			else { node.textContent = message.text; }
			if (message.role === 'user' && message.images?.length) {
				for (const image of message.images) {
					if (!['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(image.mimeType)) { continue; }
					const preview = document.createElement('img'); preview.alt = 'Attached image'; preview.src = `data:${image.mimeType};base64,${image.data}`; preview.className = 'message-image'; node.append(preview);
				}
			}
			container.append(node);
		}
	}
}
function completedTurns(task: Task): Map<number, { end: number; final: number }> {
	const turns = new Map<number, { end: number; final: number }>();
	const items = task.messages;
	for (let start = 0; start < items.length;) {
		if (items[start].role !== 'user') { start++; continue; }
		let end = start + 1;
		while (end < items.length && items[end].role !== 'user') { end++; }
		const unanswered = items.slice(start, end).some(message => message.role === 'questions' && !message.answered);
		const finished = end < items.length || task.status === 'idle';
		let final = -1;
		for (let index = start + 1; index < end; index++) { if (items[index].role === 'assistant') { final = index; } }
		if (finished && !unanswered && final > start) { turns.set(start, { end, final }); }
		start = end;
	}
	return turns;
}
function setSidebar(hidden: boolean): void {
	sidebarHidden = hidden;
	element('sidebar').hidden = hidden;
	element('show-sidebar').hidden = !hidden;
	localStorage.setItem('core-agent-sidebar-hidden', String(hidden));
}
function applyTheme(light: boolean): void {
	lightTheme = light;
	document.documentElement.setAttribute('data-theme', light ? 'light' : 'dark');
	localStorage.setItem(themeKey, light ? 'light' : 'dark');
	const toggle = element<HTMLButtonElement>('theme-toggle'); if (toggle) { toggle.textContent = light ? '☾' : '☀'; toggle.title = light ? 'Switch to dark theme' : 'Switch to light theme'; toggle.setAttribute('aria-pressed', String(light)); }
}
async function selectProject(path: string, taskId = ''): Promise<void> {
	try {
		if (path !== state.workspace) { await api('/workspace', { path }); state = await api<DesktopState>('/state'); }
		drafts.set(selected, prompt.value);
		selected = taskId || state.tasks.find(task => task.cwd === path)?.id || '';
		prompt.value = drafts.get(selected) || '';
		selectedModel = current()?.model || state.settings.model;
		element<HTMLSelectElement>('mode').value = current()?.readOnly === false ? 'agent' : 'read';
		element('error').textContent = '';
		render();
	} catch (cause) { error(cause); }
}
let draggingProject = '';
function clearDropIndicators(): void { for (const item of element('tasks').querySelectorAll('.drop-before, .drop-after')) { item.classList.remove('drop-before', 'drop-after'); } }
async function reorderProjects(dragged: string, before: string | ''): Promise<void> {
	try {
		const order = state.projects.filter(path => path !== dragged);
		if (before) { order.splice(order.indexOf(before), 0, dragged); } else { order.push(dragged); }
		state.projects = order;
		render();
		await api('/projects/reorder', { order });
	} catch (cause) { error(cause); }
}
function render(): void {
	const task = current();
	const mode = element<HTMLSelectElement>('mode');
	mode.options[1].disabled = !state.workspaceTrusted;
	if (!state.workspaceTrusted) { mode.value = 'read'; }
	const trust = element<HTMLButtonElement>('workspace-trust');
	trust.disabled = !state.workspace || task?.status === 'running';
	trust.textContent = state.workspaceTrusted ? 'Remove project trust' : 'Trust this project';
	element('project').textContent = state.workspace.split('/').pop() || 'No project open';
	element('project').title = state.workspace;
	element('task-title').textContent = task?.title || 'New task';
	element('task-title').title = task?.title || 'New task';
	const modelSelect = element<HTMLSelectElement>('model-select');
	const models = [...new Set(['z-ai/glm-5.3', 'openai/gpt-4o', state.settings.model, current()?.model, selectedModel].filter((value): value is string => !!value))];
	const modelValue = selectedModel || task?.model || state.settings.model;
	modelSelect.replaceChildren(...models.map(value => { const option = document.createElement('option'); option.value = value; option.textContent = value; return option; }));
	modelSelect.value = modelValue;
	modelSelect.disabled = task?.status === 'running';
	element('sidebar').hidden = sidebarHidden; element('show-sidebar').hidden = !sidebarHidden;
	element('connection-dot').classList.toggle('connected', state.settings.configured);
	const taskNav = element('tasks');
	const focusedNav = document.activeElement instanceof HTMLElement && taskNav.contains(document.activeElement) ? document.activeElement.dataset.navItem : undefined;
	taskNav.replaceChildren(...state.projects.map(path => {
		const group = document.createElement('details'); group.className = 'project-group'; group.open = expandedProjects.has(path) || path === state.workspace;
		group.ontoggle = () => { if (group.open) { expandedProjects.add(path); } else { expandedProjects.delete(path); } };
		const heading = document.createElement('summary');
		const project = document.createElement('button'); project.type = 'button'; project.className = `project ${path === state.workspace ? 'active' : ''}`; project.textContent = path.split('/').pop() || path; project.title = `${path}\nOption + Up or Down to reorder`;
		project.dataset.navItem = `project:${path}`;
		project.setAttribute('aria-keyshortcuts', 'Alt+ArrowUp Alt+ArrowDown');
		project.onkeydown = event => {
			if (!event.altKey || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) { return; }
			const index = state.projects.indexOf(path);
			const target = index + (event.key === 'ArrowUp' ? -1 : 1);
			if (target < 0 || target >= state.projects.length) { return; }
			event.preventDefault();
			const remaining = state.projects.filter(item => item !== path);
			void reorderProjects(path, remaining[target] || '');
		};
		project.draggable = true;
		project.ondragstart = event => { event.dataTransfer?.setData('text/plain', path); if (event.dataTransfer) { event.dataTransfer.effectAllowed = 'move'; } draggingProject = path; project.classList.add('dragging'); };
		project.ondragend = () => { draggingProject = ''; clearDropIndicators(); project.classList.remove('dragging'); };
		project.ondragover = event => {
			if (!draggingProject || draggingProject === path || !event.dataTransfer) { return; }
			event.preventDefault();
			event.dataTransfer.dropEffect = 'move';
			const rect = project.getBoundingClientRect();
			const after = event.clientY > rect.top + rect.height / 2;
			clearDropIndicators();
			project.classList.add(after ? 'drop-after' : 'drop-before');
		};
		project.ondragleave = () => project.classList.remove('drop-before', 'drop-after');
		project.ondrop = event => {
			if (!event.dataTransfer) { return; }
			const dragged = draggingProject || event.dataTransfer.getData('text/plain');
			event.preventDefault();
			draggingProject = '';
			clearDropIndicators();
			if (!dragged || dragged === path) { return; }
			const rect = project.getBoundingClientRect();
			const dropAfter = event.clientY > rect.top + rect.height / 2;
			const rest = state.projects.filter(item => item !== dragged);
			const index = rest.indexOf(path);
			// Dropping above an item inserts before it; below inserts after it.
			const before = dropAfter ? rest[index + 1] || '' : path;
			void reorderProjects(dragged, before);
		};
		project.onclick = event => { event.preventDefault(); void selectProject(path); }; heading.append(project); group.append(heading);
		for (const item of state.tasks.filter(task => task.cwd === path)) {
			const button = document.createElement('button'); button.className = `task ${item.id === selected ? 'active' : ''} ${item.status}`; button.textContent = item.title; button.title = `${item.title}\n${item.cwd}`;
			button.dataset.navItem = `task:${item.id}`;
			button.onclick = () => void selectProject(path, item.id); group.append(button);
		}
		return group;
	}));
	if (focusedNav) { [...taskNav.querySelectorAll<HTMLButtonElement>('button')].find(button => button.dataset.navItem === focusedNav)?.focus({ preventScroll: true }); }
	const contentKey = JSON.stringify([selected, task?.messages, task?.status]);
	if (contentKey !== previousMessages) {
		const nearBottom = messages.scrollHeight - messages.scrollTop - messages.clientHeight < 100;
		const openGroups = new Set(Array.from(messages.querySelectorAll<HTMLDetailsElement>('details.tool-activity[open]')).map(item => item.id));
		const openTools = new Set(Array.from(messages.querySelectorAll<HTMLDetailsElement>('details.tool-entry[open]')).map(item => item.id));
		previousMessages = contentKey;
		messages.replaceChildren();
		if (!task?.messages.length) { messages.innerHTML = empty; element('empty-open').onclick = () => void openProject(); }
		const items = task?.messages || [];
		const turns = task ? completedTurns(task) : new Map<number, { end: number; final: number }>();
		for (let index = 0; index < items.length;) {
			const turn = turns.get(index);
			if (turn && task) {
				appendTimelineRange(messages, task, items, index, index + 1, openGroups, openTools);
				const progressCount = turn.end - index - 2;
				if (progressCount > 0) {
					const details = document.createElement('details'); details.className = 'completed-work';
					const summary = document.createElement('summary'); summary.textContent = `Work details · ${progressCount} updates`; details.append(summary);
					appendTimelineRange(details, task, items, index + 1, turn.final, openGroups, openTools);
					appendTimelineRange(details, task, items, turn.final + 1, turn.end, openGroups, openTools);
					messages.append(details);
				}
				appendTimelineRange(messages, task, items, turn.final, turn.final + 1, openGroups, openTools);
				index = turn.end;
			} else {
				if (task) { appendTimelineRange(messages, task, items, index, index + 1, openGroups, openTools); }
				index++;
			}
		}
		if (task?.status === 'running') { const working = document.createElement('div'); working.className = task.activity ? 'working compacting' : 'working'; working.textContent = task.activity || 'Working…'; messages.append(working); }
		const question = task?.messages.findLast(message => message.role === 'questions' && !message.answered);
		if (question && question.id !== previousQuestion) { document.getElementById(question.id)?.scrollIntoView({ block: 'start' }); }
		else if (nearBottom && !question) { messages.scrollTop = messages.scrollHeight; }
		previousQuestion = question?.id || '';
	}
	const running = task?.status === 'running';
	const awaitingAnswer = task?.messages.some(message => message.role === 'questions' && !message.answered);
	const send = element<HTMLButtonElement>('send');
	send.type = running ? 'button' : 'submit';
	send.disabled = submitting || (!running && (!state.settings.configured || reconnecting));
	send.textContent = running ? '■' : '↑';
	send.title = running ? 'Stop task' : 'Send message';
	send.setAttribute('aria-label', send.title);
	element('connect-model').hidden = state.settings.configured || running;
	const status = element('status');
	let statusText = 'Local tools · Model requests go to your provider';
	if (reconnecting) { statusText = 'Connection lost · Reconnecting'; }
	else if (awaitingAnswer) { statusText = 'Waiting for your answer'; }
	else if (running) { statusText = 'Working with your model provider'; }
	else if (task?.status === 'stopped') { statusText = 'Stopped · Send a message to continue'; }
	else if (task?.status === 'error') { statusText = 'Task failed · Review the error and retry'; }
	else if (!state.settings.configured) { statusText = 'Connect a model to send messages'; }
	else if (state.settings.webSearchEnabled && state.settings.webSearchStatus === 'error') { statusText = 'Web search unavailable · Check Settings'; }
	if (status.textContent !== statusText) { status.textContent = statusText; }
	if (state.reviewUrl !== previousReview) { previousReview = state.reviewUrl; if (state.reviewUrl) { element<HTMLIFrameElement>('px0').src = state.reviewUrl; } else { element<HTMLIFrameElement>('px0').removeAttribute('src'); } }
	element('px0').hidden = !state.reviewUrl; element('review-placeholder').hidden = !!state.reviewUrl;
	const reviewText = element('review-placeholder').querySelector('p'); if (reviewText) { reviewText.textContent = state.reviewError || (state.workspace ? 'Starting px0…' : 'Open a project to browse files and review the agent’s changes.'); }
}
const questionDrafts = new Map<string, { selected: Set<number>; text: string }[]>();
function questionForm(task: Task, message: Message): HTMLFormElement {
	const form = document.createElement('form'); form.className = 'questions'; form.id = message.id;
	const questions = message.questions || [];
	let answers = questionDrafts.get(message.id);
	if (!answers) { answers = questions.map(() => ({ selected: new Set<number>(), text: '' })); questionDrafts.set(message.id, answers); }
	const draft = answers;
	for (const [index, question] of questions.entries()) {
		const fieldset = document.createElement('fieldset'); fieldset.disabled = !!message.answered;
		const legend = document.createElement('legend'); legend.textContent = question.question; fieldset.append(legend);
		for (const [choiceIndex, choice] of question.choices.entries()) {
			const label = document.createElement('label'); label.className = 'question-choice';
			const input = document.createElement('input'); input.type = question.multiSelect ? 'checkbox' : 'radio'; input.name = `${message.id}-${index}`; input.checked = draft[index].selected.has(choiceIndex);
			input.onchange = () => { if (!question.multiSelect) { draft[index].selected.clear(); } if (input.checked) { draft[index].selected.add(choiceIndex); } else { draft[index].selected.delete(choiceIndex); } };
			const content = document.createElement('span'); content.textContent = choice.label;
			if (choice.description) { const description = document.createElement('small'); description.textContent = choice.description; content.append(description); }
			label.append(input, content); fieldset.append(label);
		}
		if (question.allowFreeformInput) {
			const label = document.createElement('label'); label.textContent = question.choices.length ? 'Add your own answer' : 'Your answer';
			const input = document.createElement('textarea'); input.rows = 2; input.value = draft[index].text; input.oninput = () => { draft[index].text = input.value; }; label.append(input); fieldset.append(label);
		}
		form.append(fieldset);
	}
	const submit = document.createElement('button'); submit.type = 'submit'; submit.className = 'primary'; submit.textContent = message.answered ? 'Answered' : 'Submit Answers'; submit.disabled = !!message.answered; form.append(submit);
	const feedback = document.createElement('p'); feedback.setAttribute('role', 'alert'); form.append(feedback);
	form.onsubmit = async event => {
		event.preventDefault();
		if (submit.disabled) { return; }
		const values = questions.map((question, index) => [...draft[index].selected].sort().map(i => question.choices[i].label).concat(draft[index].text.trim() || []).join('; '));
		if (values.some(value => !value)) { feedback.textContent = 'Please answer each question.'; return; }
		submit.disabled = true;
		try {
			await sendTaskMessage(task.id, { prompt: questions.map((question, index) => `${question.question}\n${values[index]}`).join('\n\n'), questionId: message.id, readOnly: task.readOnly, shellApproved: message.shellApproval ? draft[0].selected.has(0) : undefined });
			state = await api<DesktopState>('/state'); render();
		} catch (cause) { feedback.textContent = cause instanceof Error ? cause.message : String(cause); submit.disabled = false; }
	};
	return form;
}
async function openProject(): Promise<void> {
	try {
		const path = native ? await invoke<string | null>('choose_folder') : window.prompt('Project folder (absolute path)');
		if (path) {
			element('error').textContent = '';
			await api('/workspace', { path });
			drafts.set(selected, prompt.value); selected = ''; prompt.value = '';
			state = await api<DesktopState>('/state'); selectedModel = state.settings.model; element<HTMLSelectElement>('mode').value = 'read'; render();
		}
	} catch (cause) { error(cause); }
}
async function newTask(): Promise<void> {
	try { if (!state.workspace) { await openProject(); state = await api<DesktopState>('/state'); if (!state.workspace) { return; } } drafts.set(selected, prompt.value); const task = await api('/tasks', { readOnly: element<HTMLSelectElement>('mode').value === 'read', model: modelChoice() }); selected = task.id; prompt.value = ''; state = await api<DesktopState>('/state'); render(); prompt.focus(); } catch (cause) { error(cause); }
}
element('open-project').onclick = () => void openProject();
element('open-release').onclick = () => { if (pendingUpdate) { void installUpdate(); } else if (native) { void invoke('open_latest_release'); } };
element('dismiss-update').onclick = () => {
	if (!installing) {
		pendingUpdate?.close();
		pendingUpdate = null;
		localStorage.setItem(dismissedUpdateKey, availableVersion);
		element('update-toast').hidden = true;
	}
};
element('new-task').onclick = () => void newTask();
element('close-sidebar').onclick = () => setSidebar(true);
element('show-sidebar').onclick = () => setSidebar(false);
element<HTMLSelectElement>('model-select').onchange = () => { selectedModel = modelChoice(); };
element('toggle-review').onclick = () => { element('review').hidden = !element('review').hidden; };
applyTheme(lightTheme);
element('theme-toggle').onclick = () => applyTheme(!lightTheme);
element('refresh-review').onclick = () => { if (state.reviewUrl) { element<HTMLIFrameElement>('px0').src = state.reviewUrl; } };
element('settings').onclick = () => { element('settings-error').textContent = ''; element('model-test-status').textContent = ''; element<HTMLInputElement>('remember-model-key').checked = false; element<HTMLSelectElement>('provider-preset').value = Object.keys(providerEndpoints).find(preset => providerEndpoints[preset] === state.settings.endpoint) || 'custom'; element<HTMLInputElement>('endpoint').value = state.settings.endpoint; element<HTMLInputElement>('model').value = state.settings.model; renderContextWindowRows(state.settings.contextWindowOverrides); element<HTMLInputElement>('api-token').value = ''; element<HTMLInputElement>('web-search-enabled').checked = state.settings.webSearchEnabled; element<HTMLInputElement>('firecrawl-url').value = state.settings.firecrawlUrl; element<HTMLInputElement>('firecrawl-key').value = ''; element('web-search-status').textContent = state.settings.webSearchStatus === 'ready' ? state.settings.webSearchMessage : state.settings.webSearchStatus === 'error' ? `Connection failed: ${state.settings.webSearchMessage}` : state.settings.webSearchEnabled ? 'Checking Firecrawl connection…' : 'Web search is off.'; element('telemetry').textContent = state.settings.telemetry ? 'Grafana Agent Observability is enabled.' : 'Grafana: set AGENTO11Y environment variables before launching to enable tracing.'; element<HTMLDialogElement>('settings-dialog').showModal(); };
element('add-context-window').onclick = () => addContextWindowRow();
const imageInput = element<HTMLInputElement>('image-input');
function renderImagePreview(): void {
	const preview = element('image-preview'); preview.replaceChildren(); preview.hidden = attachedImages.length === 0;
	for (const [index, image] of attachedImages.entries()) {
		const wrapper = document.createElement('div'); wrapper.className = 'image-preview-item';
		const thumb = document.createElement('img'); thumb.alt = 'Image to attach'; thumb.src = `data:${image.mimeType};base64,${image.data}`;
		const remove = document.createElement('button'); remove.type = 'button'; remove.textContent = '×'; remove.setAttribute('aria-label', 'Remove image'); remove.onclick = () => { attachedImages.splice(index, 1); renderImagePreview(); };
		wrapper.append(thumb, remove); preview.append(wrapper);
	}
}
// Validates and base64-encodes images so both the file picker and drag-and-drop share one path.
// Errors report every rejected file so a multi-image drop names what failed.
async function attachImages(files: Iterable<File>): Promise<void> {
	const rejected: string[] = [];
	const incoming = [...files];
	for (const file of incoming) {
		if (!['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(file.type)) { rejected.push(`${file.name || 'image'} (use PNG, JPEG, WebP, or GIF)`); continue; }
		if (file.size === 0 || file.size > 8 * 1024 * 1024) { rejected.push(`${file.name || 'image'} (each image must be 8 MB or smaller)`); continue; }
		if (attachedImages.length >= 4) { rejected.push(`${file.name || 'image'} (attach up to 4 images per message)`); continue; }
		try {
			const base64 = await new Promise<string>((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result).split(',')[1] || ''); reader.onerror = () => reject(reader.error); reader.readAsDataURL(file); });
			attachedImages.push({ mimeType: file.type as UploadedImage['mimeType'], data: base64 });
		} catch { rejected.push(`${file.name || 'image'} (could not be read)`); }
	}
	renderImagePreview();
	if (rejected.length) { throw new Error(`Could not attach: ${rejected.join('; ')}.`); }
}
element('attach-image').onclick = () => imageInput.click();
imageInput.onchange = async () => {
	try { await attachImages(imageInput.files ?? []); element('error').textContent = ''; }
	catch (cause) { error(cause); }
	finally { imageInput.value = ''; }
};
// Drag-and-drop onto the composer attaches images through the same validation as the picker.
const composer = element('composer');
composer.addEventListener('dragover', event => {
	if (!event.dataTransfer?.types.includes('Files')) { return; }
	event.preventDefault(); event.dataTransfer.dropEffect = 'copy'; composer.classList.add('drag-over');
});
composer.addEventListener('dragleave', event => { if (!event.relatedTarget || !composer.contains(event.relatedTarget as Node)) { composer.classList.remove('drag-over'); } });
composer.addEventListener('drop', async event => {
	const files = [...(event.dataTransfer?.files ?? [])];
	if (!files.length) { composer.classList.remove('drag-over'); return; } // text drops keep the default behavior
	event.preventDefault();
	composer.classList.remove('drag-over');
	try { await attachImages(files); element('error').textContent = ''; prompt.focus(); }
	catch (cause) { error(cause); }
});
// Dropping an image outside the composer must not navigate the privileged desktop page away.
document.addEventListener('dragover', event => { if (event.dataTransfer?.types.includes('Files')) { event.preventDefault(); } });
document.addEventListener('drop', event => { if (event.dataTransfer?.types.includes('Files')) { event.preventDefault(); } });
element('close-settings').onclick = () => element<HTMLDialogElement>('settings-dialog').close();
element('connect-model').onclick = () => element('settings').click();
const providerEndpoints: Record<string, string> = {
	openrouter: 'https://openrouter.ai/api/v1/chat/completions',
	openai: 'https://api.openai.com/v1/chat/completions',
};
element<HTMLSelectElement>('provider-preset').onchange = event => {
	const preset = (event.currentTarget as HTMLSelectElement).value;
	if (!providerEndpoints[preset]) { return; }
	const endpoint = element<HTMLInputElement>('endpoint');
	if (endpoint.value !== providerEndpoints[preset]) { element<HTMLInputElement>('api-token').value = ''; }
	endpoint.value = providerEndpoints[preset];
	element('model-test-status').textContent = '';
};
element<HTMLInputElement>('endpoint').oninput = () => { element<HTMLSelectElement>('provider-preset').value = 'custom'; };
element('test-model').onclick = async () => {
	const button = element<HTMLButtonElement>('test-model');
	const status = element('model-test-status');
	button.disabled = true;
	status.textContent = 'Testing with your provider…';
	try {
		const result = await api<{ model: string }>('/settings/model/test', {
			endpoint: element<HTMLInputElement>('endpoint').value,
			token: element<HTMLInputElement>('api-token').value,
			model: element<HTMLInputElement>('model').value,
		});
		status.textContent = `Connected to ${result.model}. Save to use this setup.`;
	} catch (cause) {
		status.textContent = cause instanceof Error ? cause.message : String(cause);
	} finally { button.disabled = false; }
};
element('clear-desktop-data').onclick = async () => {
	if (!window.confirm('Clear all saved tasks, attachments, and runtime logs from this Mac?')) { return; }
	try {
		await api('/data/clear', {});
		selected = '';
		drafts.clear();
		questionDrafts.clear();
		attachedImages = [];
		prompt.value = '';
		state = await api<DesktopState>('/state');
		renderImagePreview();
		render();
		element<HTMLDialogElement>('settings-dialog').close();
	} catch (cause) {
		element('settings-error').textContent = cause instanceof Error ? cause.message : String(cause);
	}
};
element('workspace-trust').onclick = async () => {
	const trust = element<HTMLButtonElement>('workspace-trust');
	trust.disabled = true;
	try {
		await api('/workspace/trust', { path: state.workspace, trusted: !state.workspaceTrusted });
		state = await api<DesktopState>('/state');
		element<HTMLInputElement>('endpoint').value = state.settings.endpoint;
		element('settings-error').textContent = '';
	} catch (cause) {
		element('settings-error').textContent = cause instanceof Error ? cause.message : String(cause);
	} finally { render(); }
};
function renderAgniAccount(): void {
	element('account-status').textContent = agniLoginPending ? 'Waiting for authorization in your browser…' : agniAccount?.email || (agniAccount ? 'Signed in to Agni' : 'Not signed in');
	element<HTMLButtonElement>('login-agni').textContent = agniLoginPending ? 'Cancel sign-in' : agniAccount ? 'Sign in with another account' : 'Sign in to Agni';
	element<HTMLButtonElement>('logout-agni').hidden = !agniAccount;
}
element('login-agni').onclick = () => { void beginAgniLogin(); };
element('logout-agni').onclick = async () => { try { await api('/oauth/logout', {}); agniAccount = undefined; renderAgniAccount(); } catch (cause) { error(cause); } };
async function beginAgniLogin(): Promise<void> {
	if (agniLoginPending) { agniLoginPending = false; void api('/oauth/cancel', {}); renderAgniAccount(); return; }
	agniLoginPending = true; renderAgniAccount();
	try {
		const start = await api<{ authorizationUrl: string; verifier: string }>('/oauth/start', {});
		if (native) { await invoke('open_agni_login', { url: start.authorizationUrl }); }
		else { window.open(start.authorizationUrl, '_blank', 'noopener'); }
		const deadline = Date.now() + 5 * 60_000;
		while (agniLoginPending && Date.now() < deadline) {
			await new Promise(resolve => window.setTimeout(resolve, 1000));
			if (!agniLoginPending) { break; }
			const result = await api<{ status: 'pending' | 'authorized' | 'expired'; code?: string }>('/oauth/result');
			if (result.status === 'expired') { throw new Error('The Agni sign-in request expired. Please try again.'); }
			if (result.status === 'authorized' && result.code) {
				const completed = await api<{ account: { uid: string; email: string; displayName: string } }>('/oauth/exchange', { code: result.code, verifier: start.verifier });
				agniAccount = completed.account;
				break;
			}
		}
		if (agniLoginPending && !agniAccount) { throw new Error('Sign-in timed out. Return to Agni and try again.'); }
	} catch (cause) { element('settings-error').textContent = cause instanceof Error ? cause.message : String(cause); }
	finally { agniLoginPending = false; renderAgniAccount(); }
}
element('keychain-choice').hidden = !native;
element('clear-model-key').onclick = async () => {
	if (!window.confirm('Clear the current model key and any key remembered by Agni?')) { return; }
	try {
		await api('/settings/model/clear', {});
		if (native) { await invoke('forget_model_key'); }
		state = await api<DesktopState>('/state');
		element<HTMLInputElement>('api-token').value = '';
		element<HTMLInputElement>('remember-model-key').checked = false;
		element('model-test-status').textContent = 'Model key cleared.';
		render();
	} catch (cause) {
		element('settings-error').textContent = cause instanceof Error ? cause.message : String(cause);
	}
};
element('settings-form').onsubmit = async event => {
	event.preventDefault();
	const submit = element<HTMLButtonElement>('settings-save');
	submit.disabled = true;
	element('settings-error').textContent = '';
	const endpoint = element<HTMLInputElement>('endpoint').value;
	const token = element<HTMLInputElement>('api-token').value.trim();
	const remember = native && element<HTMLInputElement>('remember-model-key').checked;
	const webSearchEnabled = element<HTMLInputElement>('web-search-enabled').checked;
	element('web-search-status').textContent = webSearchEnabled ? 'Checking Firecrawl search…' : 'Web search is off.';
	try {
		if (remember && !token) { throw new Error('Enter the model key you want to remember.'); }
		await api('/settings', {
			endpoint, token, webSearchEnabled,
			model: element<HTMLInputElement>('model').value,
			contextWindowOverrides: JSON.stringify(readContextWindowOverrides()),
			firecrawlUrl: element<HTMLInputElement>('firecrawl-url').value,
			firecrawlKey: element<HTMLInputElement>('firecrawl-key').value,
		});
		state = await api<DesktopState>('/state');
		selectedModel = state.settings.model;
		render();
		if (native && token) {
			if (remember) { await invoke('remember_model_key', { endpoint, token }); }
			else { await invoke('forget_model_key'); }
		}
		element<HTMLInputElement>('api-token').value = '';
		element<HTMLInputElement>('firecrawl-key').value = '';
		element<HTMLInputElement>('remember-model-key').checked = false;
		element<HTMLDialogElement>('settings-dialog').close();
		element('error').textContent = '';
	} catch (cause) {
		element('settings-error').textContent = cause instanceof Error ? cause.message : String(cause);
	} finally { submit.disabled = false; }
};
element('send').onclick = async () => {
	if (current()?.status !== 'running') { return; }
	try { await api(`/tasks/${selected}/cancel`, {}); } catch (cause) { error(cause); }
};
element('composer').onsubmit = async event => {
	event.preventDefault();
	if (submitting || reconnecting || current()?.status === 'running') { return; }
	if (!state.settings.configured) { element('settings').click(); return; }
	const value = prompt.value.trim();
	const images = attachedImages.slice();
	if (!value && !images.length) { return; }
	submitting = true;
	element<HTMLButtonElement>('send').disabled = true;
	let taskId = selected;
	try {
		if (!taskId) { await newTask(); taskId = selected; }
		if (!taskId) { return; }
		element('error').textContent = '';
		await sendTaskMessage(taskId, { prompt: value, images, readOnly: element<HTMLSelectElement>('mode').value === 'read', model: modelChoice() });
		if (selected === taskId && prompt.value.trim() === value) { prompt.value = ''; }
		if (selected === taskId) { attachedImages = attachedImages.filter(image => !images.includes(image)); renderImagePreview(); }
		drafts.delete(taskId);
	} catch (cause) {
		if (selected === taskId) { prompt.value ||= value; }
		else { drafts.set(taskId, value); }
		error(cause);
	} finally { submitting = false; render(); }
};
prompt.onkeydown = event => { if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && current()?.status !== 'running') { event.preventDefault(); element<HTMLFormElement>('composer').requestSubmit(); } };
document.addEventListener('keydown', event => { if ((event.metaKey || event.ctrlKey) && event.key === 'n') { event.preventDefault(); void newTask(); } });
// Keep links from navigating the privileged desktop page.
messages.addEventListener('click', event => { if ((event.target as Element).closest('a')) { event.preventDefault(); } });
async function subscribe(): Promise<void> {
	while (true) {
		try {
			const response = await fetch(connection.endpoint + '/events', { headers: { 'x-core-agent-token': connection.token } }); if (!response.ok || !response.body) { throw new Error('Agent connection lost.'); }
			const reader = response.body.pipeThrough(new TextDecoderStream()).getReader(); let buffer = '';
			while (true) { const chunk = await reader.read(); if (chunk.done) { break; } buffer += chunk.value; let index; while ((index = buffer.indexOf('\n\n')) >= 0) { const line = buffer.slice(0, index); buffer = buffer.slice(index + 2); if (line.startsWith('data: ')) { state = JSON.parse(line.slice(6)); reconnecting = false; render(); } } }
		} catch { /* Brief event-stream disconnects are retried below. */ }
		reconnecting = true; render();
		await new Promise(resolve => setTimeout(resolve, 2000));
	}
}
try {
	connection = native ? await invoke<Connection>('connection') : { endpoint: location.origin, token: location.hash.slice(1) };
	version = native ? await invoke<string>('app_version') : '0.1.0';
	const accountSession = await api<{ enabled: boolean; account: { uid: string; email: string; displayName: string } | null }>('/oauth/session');
	element('account-section').hidden = !accountSession.enabled;
	agniAccount = accountSession.account || undefined;
	renderAgniAccount();
	state = await api<DesktopState>('/state'); selected = state.tasks.find(task => task.cwd === state.workspace)?.id || ''; selectedModel = current()?.model || state.settings.model; element<HTMLSelectElement>('mode').value = current()?.readOnly === false ? 'agent' : 'read'; render(); void subscribe();
	scheduleUpdateChecks();
} catch (cause) { error(cause); }
