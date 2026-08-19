/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/chatSessionTabsBar.css';
import { $, addDisposableListener, append, clearNode, EventType, getWindow, scheduleAtNextAnimationFrame } from '../../../../../../base/browser/dom.js';
import { Emitter } from '../../../../../../base/common/event.js';
import { Disposable, DisposableResourceMap, DisposableStore, MutableDisposable } from '../../../../../../base/common/lifecycle.js';
import { ResourceMap, ResourceSet } from '../../../../../../base/common/map.js';
import { URI } from '../../../../../../base/common/uri.js';
import { localize } from '../../../../../../nls.js';
import { ICommandService } from '../../../../../../platform/commands/common/commands.js';
import { Codicon } from '../../../../../../base/common/codicons.js';
import { ThemeIcon } from '../../../../../../base/common/themables.js';
import { IAgentSessionsService } from '../../agentSessions/agentSessionsService.js';
import { ACTION_ID_NEW_CHAT } from '../../actions/chatActions.js';
import { isEqual } from '../../../../../../base/common/resources.js';
import { truncate } from '../../../../../../base/common/strings.js';
import { ChatEditorTitleMaxLength } from '../../../common/constants.js';
import { IChatModelReference, IChatService } from '../../../common/chatService/chatService.js';
import { ChatViewPaneTarget, IChatWidgetService } from '../../chat.js';

export const CHAT_SESSION_TAB_MAX = 12;

export interface IChatSessionTabSortable {
	isArchived(): boolean;
	timing: { created?: number; lastRequestEnded?: number };
}

export interface IChatSessionTabSource extends IChatSessionTabSortable {
	readonly resource: URI;
	readonly label?: string;
}

export interface IChatSessionTabItem {
	readonly resource: URI;
	readonly label: string;
	readonly untitled: boolean;
}

export function getChatSessionTabLabel(label: string | undefined, untitled = localize('chatSessionTabs.untitled', "Chat")): string {
	const firstLine = (label ?? '').split('\n')[0].trim();
	if (!firstLine) {
		return untitled;
	}
	return truncate(firstLine, ChatEditorTitleMaxLength);
}

export function sessionTabCreatedTime(session: IChatSessionTabSortable): number {
	return session.timing.created ?? session.timing.lastRequestEnded ?? 0;
}

function untitledTabLabel(): string {
	return localize('chatSessionTabs.newChatTab', "New Chat");
}

function toListedTab(session: IChatSessionTabSource): IChatSessionTabItem {
	return {
		resource: session.resource,
		label: getChatSessionTabLabel(session.label),
		untitled: false,
	};
}

/**
 * Browser-like tab order: keep the existing strip, update labels in place,
 * append newcomers on the right, and keep empty chats even after they are
 * no longer active. Never re-sort by recency on click.
 */
export function mergeSessionTabs(
	previous: readonly IChatSessionTabItem[],
	sessions: readonly IChatSessionTabSource[],
	active?: URI,
	maxTabs = CHAT_SESSION_TAB_MAX,
	seedFromModel = true,
): IChatSessionTabItem[] {
	const listed = new ResourceMap<IChatSessionTabSource>();
	const archived = new ResourceSet();
	for (const session of sessions) {
		if (session.isArchived()) {
			archived.add(session.resource);
		} else {
			listed.set(session.resource, session);
		}
	}

	const result: IChatSessionTabItem[] = [];
	const seen = new ResourceSet();

	for (const tab of previous) {
		if (archived.has(tab.resource)) {
			continue;
		}
		const session = listed.get(tab.resource);
		result.push(session ? toListedTab(session) : tab);
		seen.add(tab.resource);
	}

	// First paint only: seed from the sessions model. Later rebuilds must not
	// pull the rest of history into the strip — that reorders and can shove
	// the clicked tab into slot 1 when the cap runs.
	if (previous.length === 0 && seedFromModel) {
		const seeded = [...listed.values()]
			.sort((a, b) => sessionTabCreatedTime(a) - sessionTabCreatedTime(b));
		for (const session of seeded) {
			result.push(toListedTab(session));
			seen.add(session.resource);
		}
	}

	if (active && !seen.has(active)) {
		const session = listed.get(active);
		result.push(session ? toListedTab(session) : {
			resource: active,
			label: untitledTabLabel(),
			untitled: true,
		});
	}

	if (result.length <= maxTabs) {
		return result;
	}

	// Drop from the left so order of remaining tabs is unchanged. If the
	// active tab would be dropped, keep it on the right — never slot 1.
	const overflow = result.length - maxTabs;
	const kept = result.slice(overflow);
	if (active && !kept.some(tab => isEqual(tab.resource, active))) {
		const activeTab = result.find(tab => isEqual(tab.resource, active));
		if (activeTab) {
			return [...kept.slice(1), activeTab];
		}
	}
	return kept;
}

export function closeSessionTab(
	tabs: readonly IChatSessionTabItem[],
	resource: URI,
	active: URI | undefined,
): { tabs: IChatSessionTabItem[]; active: URI | undefined } {
	const closedIndex = tabs.findIndex(tab => isEqual(tab.resource, resource));
	if (closedIndex === -1) {
		return { tabs: [...tabs], active };
	}

	const remaining = tabs.filter(tab => !isEqual(tab.resource, resource));
	if (!active || !isEqual(active, resource)) {
		return { tabs: remaining, active };
	}

	return {
		tabs: remaining,
		active: remaining[Math.min(closedIndex, remaining.length - 1)]?.resource,
	};
}

/**
 * Compact browser-like tabs for agent sessions in the regular Chat view.
 * Shown above the chat transcript so the side-by-side sessions list is not needed.
 */
export class ChatSessionTabsBar extends Disposable {

	readonly element: HTMLElement;

	private readonly _tabsRow: HTMLElement;
	private readonly _newButton: HTMLButtonElement;
	private readonly _tabDisposables = this._register(new DisposableStore());
	private readonly _focusRestore = this._register(new MutableDisposable());
	private readonly _sessionRefs = this._register(new DisposableResourceMap<IChatModelReference>());
	private readonly _tabElements = new ResourceMap<HTMLButtonElement>();
	private readonly _onDidChangeHeight = this._register(new Emitter<void>());
	readonly onDidChangeHeight = this._onDidChangeHeight.event;
	private _tabs: IChatSessionTabItem[] = [];
	private _activeResource: URI | undefined;
	private _lastKnownHeight = 0;
	private _seededFromModel = false;
	private _restoreActiveTabFocus = false;

	constructor(
		@IAgentSessionsService private readonly agentSessionsService: IAgentSessionsService,
		@ICommandService private readonly commandService: ICommandService,
		@IChatService private readonly chatService: IChatService,
		@IChatWidgetService private readonly chatWidgetService: IChatWidgetService,
	) {
		super();

		this.element = $('.chat-session-tabs-bar');
		this._tabsRow = append(this.element, $('.chat-session-tabs-row'));

		const newButton = this._newButton = append(this.element, $('button.chat-session-tabs-new')) as HTMLButtonElement;
		newButton.type = 'button';
		newButton.title = localize('chatSessionTabs.new', "New Chat");
		newButton.setAttribute('aria-label', localize('chatSessionTabs.new', "New Chat"));
		newButton.classList.add(...ThemeIcon.asClassNameArray(Codicon.add));
		this._register(addDisposableListener(newButton, EventType.CLICK, () => {
			void this.commandService.executeCommand(ACTION_ID_NEW_CHAT);
		}));

		this._register(this.agentSessionsService.model.onDidChangeSessions(() => this.rebuild()));
		this._register(this.agentSessionsService.onDidChangeSessionArchivedState(() => this.rebuild()));
		this.rebuild();
	}

	setActiveSession(resource: URI | undefined): void {
		if (isEqual(this._activeResource, resource)) {
			this._restoreActiveTabFocusIfNeeded();
			return;
		}
		this._activeResource = resource;
		this.rebuild();
		this._restoreActiveTabFocusIfNeeded();
	}

	getHeight(): number {
		if (this.element.style.display === 'none') {
			return 0;
		}
		return this.element.offsetHeight;
	}

	private rebuild(): void {
		const sessions = this.agentSessionsService.model.sessions;
		const seedFromModel = !this._seededFromModel;
		this._tabs = mergeSessionTabs(this._tabs, sessions, this._activeResource, CHAT_SESSION_TAB_MAX, seedFromModel);
		if (seedFromModel && (sessions.length > 0 || this._activeResource)) {
			this._seededFromModel = true;
		}
		this._syncSessionRefs();

		this._tabDisposables.clear();
		this._tabElements.clear();
		clearNode(this._tabsRow);

		const hasTabs = this._tabs.length > 0;
		this.element.style.display = hasTabs ? '' : 'none';
		if (!hasTabs) {
			return;
		}

		let activeTab: HTMLElement | undefined;
		for (const tab of this._tabs) {
			const el = this._createTab(tab);
			if (el.classList.contains('active')) {
				activeTab = el;
			}
		}
		if (activeTab) {
			this._scrollTabIntoRow(activeTab);
		}

		const height = this.getHeight();
		if (height !== this._lastKnownHeight) {
			this._lastKnownHeight = height;
			this._onDidChangeHeight.fire();
		}
	}

	private _syncSessionRefs(): void {
		const wanted = new ResourceSet(this._tabs.map(tab => tab.resource));
		for (const resource of [...this._sessionRefs.keys()]) {
			if (!wanted.has(resource)) {
				this._sessionRefs.deleteAndDispose(resource);
			}
		}
		for (const tab of this._tabs) {
			if (this._sessionRefs.has(tab.resource)) {
				continue;
			}
			const ref = this.chatService.acquireExistingSession(tab.resource, 'ChatSessionTabsBar');
			if (ref) {
				this._sessionRefs.set(tab.resource, ref);
			}
		}
	}

	private _scrollTabIntoRow(tab: HTMLElement): void {
		const row = this._tabsRow;
		const left = tab.offsetLeft;
		const right = left + tab.offsetWidth;
		if (left < row.scrollLeft) {
			row.scrollLeft = left;
		} else if (right > row.scrollLeft + row.clientWidth) {
			row.scrollLeft = right - row.clientWidth;
		}
	}

	private _createTab(tab: IChatSessionTabItem): HTMLElement {
		const container = append(this._tabsRow, $('.chat-session-tabs-tab-container'));
		const el = append(container, $('button.chat-session-tabs-tab')) as HTMLButtonElement;
		el.type = 'button';
		el.setAttribute('role', 'tab');
		el.title = tab.label;
		el.setAttribute('aria-label', tab.label);
		el.classList.toggle('untitled', tab.untitled);
		const active = !!this._activeResource && isEqual(this._activeResource, tab.resource);
		container.classList.toggle('active', active);
		el.classList.toggle('active', active);
		el.setAttribute('aria-selected', String(active));
		this._tabElements.set(tab.resource, el);

		const label = append(el, $('.chat-session-tabs-tab-label'));
		label.textContent = tab.label;

		const closeButton = append(container, $('button.chat-session-tabs-close')) as HTMLButtonElement;
		closeButton.type = 'button';
		closeButton.title = localize('chatSessionTabs.close', "Close {0}", tab.label);
		closeButton.setAttribute('aria-label', closeButton.title);
		closeButton.classList.add(...ThemeIcon.asClassNameArray(Codicon.close));
		const close = () => this._closeTab(tab, closeButton.ownerDocument.activeElement === closeButton);
		this._tabDisposables.add(addDisposableListener(closeButton, EventType.CLICK, event => {
			event.preventDefault();
			event.stopPropagation();
			close();
		}));
		this._tabDisposables.add(addDisposableListener(closeButton, EventType.KEY_DOWN, event => {
			if (event.key !== 'Enter' && event.key !== ' ') {
				return;
			}
			event.preventDefault();
			event.stopPropagation();
			close();
		}));

		this._tabDisposables.add(addDisposableListener(el, EventType.CLICK, () => {
			void this.chatWidgetService.openSession(tab.resource, ChatViewPaneTarget);
		}));
		return el;
	}

	private _closeTab(tab: IChatSessionTabItem, restoreFocus: boolean): void {
		const closedActiveTab = !!this._activeResource && isEqual(this._activeResource, tab.resource);
		const result = closeSessionTab(this._tabs, tab.resource, this._activeResource);
		this._tabs = result.tabs;
		this._activeResource = result.active;
		this._restoreActiveTabFocus = restoreFocus && closedActiveTab;
		this.rebuild();
		if (restoreFocus) {
			this._focusActiveTab();
			this._restoreActiveTabFocusIfNeeded();
		}

		if (closedActiveTab && result.active) {
			void this.chatWidgetService.openSession(result.active, ChatViewPaneTarget, { preserveFocus: restoreFocus })
				.finally(() => this._restoreActiveTabFocusIfNeeded());
		} else if (closedActiveTab) {
			void this.commandService.executeCommand(ACTION_ID_NEW_CHAT)
				.finally(() => this._restoreActiveTabFocusIfNeeded());
		}
	}

	private _restoreActiveTabFocusIfNeeded(): void {
		if (!this._restoreActiveTabFocus) {
			return;
		}
		this._restoreActiveTabFocus = false;
		this._focusRestore.value = scheduleAtNextAnimationFrame(getWindow(this._tabsRow), () => {
			this._focusActiveTab();
		});
	}

	private _focusActiveTab(): void {
		const activeTab = this._activeResource ? this._tabElements.get(this._activeResource) : undefined;
		(activeTab ?? this._newButton).focus();
	}
}
