/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/chatSessionTabsBar.css';
import { $, addDisposableListener, append, clearNode, EventType } from '../../../../../../base/browser/dom.js';
import { Disposable, DisposableStore } from '../../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../../base/common/uri.js';
import { localize } from '../../../../../../nls.js';
import { IInstantiationService } from '../../../../../../platform/instantiation/common/instantiation.js';
import { ICommandService } from '../../../../../../platform/commands/common/commands.js';
import { Codicon } from '../../../../../../base/common/codicons.js';
import { ThemeIcon } from '../../../../../../base/common/themables.js';
import { IAgentSession } from '../../agentSessions/agentSessionsModel.js';
import { IAgentSessionsService } from '../../agentSessions/agentSessionsService.js';
import { openSession } from '../../agentSessions/agentSessionsOpener.js';
import { ACTION_ID_NEW_CHAT } from '../../actions/chatActions.js';
import { isEqual } from '../../../../../../base/common/resources.js';
import { truncate } from '../../../../../../base/common/strings.js';
import { ChatEditorTitleMaxLength } from '../../../common/constants.js';

export const CHAT_SESSION_TAB_MAX = 12;

export interface IChatSessionTabSortable {
	isArchived(): boolean;
	timing: { created?: number; lastRequestEnded?: number };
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

/** Oldest on the left, newest on the right. Caps to the most recently created tabs. */
export function selectSessionsForTabs<T extends IChatSessionTabSortable>(sessions: readonly T[], maxTabs = CHAT_SESSION_TAB_MAX): T[] {
	return sessions
		.filter(s => !s.isArchived())
		.sort((a, b) => sessionTabCreatedTime(a) - sessionTabCreatedTime(b))
		.slice(-maxTabs);
}

/** Empty/untitled chats are omitted from the sessions model until they have a request. */
export function shouldAppendUntitledActiveTab(listedResources: readonly URI[], active: URI | undefined): boolean {
	return !!active && !listedResources.some(resource => isEqual(resource, active));
}

/**
 * Compact browser-like tabs for agent sessions in the regular Chat view.
 * Shown above the chat transcript so the side-by-side sessions list is not needed.
 */
export class ChatSessionTabsBar extends Disposable {

	readonly element: HTMLElement;

	private readonly _tabsRow: HTMLElement;
	private readonly _tabDisposables = this._register(new DisposableStore());
	private _activeResource: URI | undefined;

	constructor(
		@IAgentSessionsService private readonly agentSessionsService: IAgentSessionsService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@ICommandService private readonly commandService: ICommandService,
	) {
		super();

		this.element = $('.chat-session-tabs-bar');
		this._tabsRow = append(this.element, $('.chat-session-tabs-row'));

		const newButton = append(this.element, $('button.chat-session-tabs-new'));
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
			return;
		}
		this._activeResource = resource;
		this.rebuild();
	}

	getHeight(): number {
		if (this.element.style.display === 'none') {
			return 0;
		}
		return this.element.offsetHeight;
	}

	private rebuild(): void {
		this._tabDisposables.clear();
		clearNode(this._tabsRow);

		const sessions = selectSessionsForTabs(this.agentSessionsService.model.sessions);
		const listedResources = sessions.map(session => session.resource);
		const appendUntitled = shouldAppendUntitledActiveTab(listedResources, this._activeResource);

		const hasTabs = sessions.length > 0 || appendUntitled;
		this.element.style.display = hasTabs ? '' : 'none';
		if (!hasTabs) {
			return;
		}

		let activeTab: HTMLElement | undefined;
		for (const session of sessions) {
			const tab = this._createTab(session);
			if (tab.classList.contains('active')) {
				activeTab = tab;
			}
		}
		if (appendUntitled && this._activeResource) {
			activeTab = this._createUntitledTab(this._activeResource);
		}
		activeTab?.scrollIntoView({ inline: 'nearest', block: 'nearest' });
	}

	private _createUntitledTab(resource: URI): HTMLButtonElement {
		const label = localize('chatSessionTabs.newChatTab', "New Chat");
		const tab = append(this._tabsRow, $('button.chat-session-tabs-tab.untitled')) as HTMLButtonElement;
		tab.type = 'button';
		tab.setAttribute('role', 'tab');
		tab.textContent = label;
		tab.title = label;
		tab.setAttribute('aria-label', label);
		tab.classList.add('active');
		tab.setAttribute('aria-selected', 'true');
		this._tabDisposables.add(addDisposableListener(tab, EventType.CLICK, () => {
			this.setActiveSession(resource);
		}));
		return tab;
	}

	private _createTab(session: IAgentSession): HTMLButtonElement {
		const tab = append(this._tabsRow, $('button.chat-session-tabs-tab')) as HTMLButtonElement;
		tab.type = 'button';
		tab.setAttribute('role', 'tab');
		const fullLabel = session.label?.trim() || localize('chatSessionTabs.untitled', "Chat");
		tab.textContent = getChatSessionTabLabel(session.label);
		tab.title = fullLabel;
		tab.setAttribute('aria-label', fullLabel);
		const active = !!this._activeResource && isEqual(this._activeResource, session.resource);
		tab.classList.toggle('active', active);
		tab.setAttribute('aria-selected', String(active));

		this._tabDisposables.add(addDisposableListener(tab, EventType.CLICK, () => {
			void this.instantiationService.invokeFunction(openSession, session);
		}));
		return tab;
	}
}
