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

const MAX_TABS = 12;

function sessionSortTime(session: IAgentSession): number {
	return session.timing.lastRequestEnded ?? session.timing.created ?? 0;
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

		const sessions = this.agentSessionsService.model.sessions
			.filter(s => !s.isArchived())
			.sort((a, b) => sessionSortTime(b) - sessionSortTime(a))
			.slice(0, MAX_TABS);

		const hasSessions = sessions.length > 0;
		this.element.style.display = hasSessions ? '' : 'none';
		if (!hasSessions) {
			return;
		}

		for (const session of sessions) {
			this._createTab(session);
		}
	}

	private _createTab(session: IAgentSession): void {
		const tab = append(this._tabsRow, $('button.chat-session-tabs-tab')) as HTMLButtonElement;
		tab.type = 'button';
		tab.setAttribute('role', 'tab');
		tab.textContent = session.label || localize('chatSessionTabs.untitled', "Chat");
		tab.title = session.label;
		const active = !!this._activeResource && isEqual(this._activeResource, session.resource);
		tab.classList.toggle('active', active);
		tab.setAttribute('aria-selected', String(active));

		this._tabDisposables.add(addDisposableListener(tab, EventType.CLICK, () => {
			void this.instantiationService.invokeFunction(openSession, session);
		}));
	}
}
