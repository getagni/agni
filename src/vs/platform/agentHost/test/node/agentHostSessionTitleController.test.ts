/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { NullLogService } from '../../../log/common/log.js';
import { AgentHostStateManager } from '../../node/agentHostStateManager.js';
import { AgentHostSessionTitleController } from '../../node/agentHostSessionTitleController.js';
import { ActionType } from '../../common/state/sessionActions.js';
import { MessageKind, ResponsePartKind, SessionStatus, TurnState, type SessionSummary, type Turn } from '../../common/state/sessionState.js';
import { createSessionDataService, TestSessionDatabase } from '../common/sessionTestHelpers.js';

suite('AgentHostSessionTitleController', () => {
	const disposables = new DisposableStore();

	teardown(() => disposables.clear());
	ensureNoDisposablesAreLeakedInTestSuite();

	function createSummary(session: URI, title = ''): SessionSummary {
		return {
			resource: session.toString(),
			provider: 'copilot',
			title,
			status: SessionStatus.Idle,
			createdAt: new Date(1).toISOString(),
			modifiedAt: new Date(1).toISOString(),
		};
	}

	async function waitForCondition(predicate: () => boolean | Promise<boolean>, message: string): Promise<void> {
		for (let i = 0; i < 20; i++) {
			if (await predicate()) {
				return;
			}
			await new Promise(resolve => setTimeout(resolve, 5));
		}
		assert.ok(await predicate(), message);
	}

	function setup(title = ''): {
		controller: AgentHostSessionTitleController;
		stateManager: AgentHostStateManager;
		session: URI;
		db: TestSessionDatabase;
		titleActions: string[];
	} {
		const stateManager = disposables.add(new AgentHostStateManager(new NullLogService()));
		const db = new TestSessionDatabase();
		const session = URI.parse('agenthost-session://copilot/session-title-test');
		stateManager.createSession(createSummary(session, title));
		const titleActions: string[] = [];
		disposables.add(stateManager.onDidEmitEnvelope(e => {
			if (e.action.type === ActionType.SessionTitleChanged) {
				titleActions.push(e.action.title);
			}
		}));
		const controller = disposables.add(new AgentHostSessionTitleController(stateManager, {
			sessionDataService: createSessionDataService(db),
		}, new NullLogService()));
		return { controller, stateManager, session, db, titleActions };
	}

	test('seedTitleFromFirstMessage applies and persists a local fallback title', async () => {
		const { controller, session, db, titleActions } = setup();

		controller.seedTitleFromFirstMessage(session.toString(), '  Please   explain title generation  ');
		await waitForCondition(async () => await db.getMetadata('customTitle') === 'Please explain title generation', 'fallback title should be persisted');

		assert.deepStrictEqual({
			titles: titleActions,
			persistedTitle: await db.getMetadata('customTitle'),
		}, {
			titles: ['Please explain title generation'],
			persistedTitle: 'Please explain title generation',
		});
	});

	test('seedTitleFromFirstMessage skips sessions with an existing title', async () => {
		const { controller, stateManager, session, db, titleActions } = setup('Forked: Source title');

		controller.seedTitleFromFirstMessage(session.toString(), 'Continue forked session');
		await Promise.resolve();

		assert.deepStrictEqual({
			title: stateManager.getSessionState(session.toString())?.title,
			titles: titleActions,
			persistedTitle: await db.getMetadata('customTitle'),
		}, {
			title: 'Forked: Source title',
			titles: [],
			persistedTitle: undefined,
		});
	});

	test('seedProvisionalTitle titles the session from the suggestion', async () => {
		const { controller, stateManager, session, db, titleActions } = setup();

		controller.seedProvisionalTitle(session.toString(), 'ls -la');
		await waitForCondition(async () => await db.getMetadata('customTitle') === 'ls -la', 'provisional title should be persisted');

		assert.deepStrictEqual({
			title: stateManager.getSessionState(session.toString())?.title,
			titles: titleActions,
			persistedTitle: await db.getMetadata('customTitle'),
		}, {
			title: 'ls -la',
			titles: ['ls -la'],
			persistedTitle: 'ls -la',
		});
	});

	test('seedProvisionalTitle refreshes a provisional title with a later suggestion', async () => {
		const { controller, stateManager, session, db } = setup();

		controller.seedProvisionalTitle(session.toString(), 'ls -la');
		await waitForCondition(async () => await db.getMetadata('customTitle') === 'ls -la', 'first provisional title should be persisted');
		controller.seedProvisionalTitle(session.toString(), 'git status');
		await waitForCondition(async () => await db.getMetadata('customTitle') === 'git status', 'second provisional title should be persisted');

		assert.strictEqual(stateManager.getSessionState(session.toString())?.title, 'git status');
	});

	test('seedProvisionalTitle does not clobber a changed title', async () => {
		const { controller, stateManager, session, db, titleActions } = setup();

		controller.seedProvisionalTitle(session.toString(), 'ls -la');
		await waitForCondition(async () => await db.getMetadata('customTitle') === 'ls -la', 'provisional title should be persisted');
		stateManager.dispatchServerAction(session.toString(), { type: ActionType.SessionTitleChanged, title: 'Manual title' });
		controller.seedProvisionalTitle(session.toString(), 'git status');
		await Promise.resolve();

		assert.deepStrictEqual({
			title: stateManager.getSessionState(session.toString())?.title,
			titles: titleActions,
		}, {
			title: 'Manual title',
			titles: ['ls -la', 'Manual title'],
		});
	});

	function firstTurn(text: string): Turn {
		return {
			id: 'turn-1',
			message: { text, origin: { kind: MessageKind.User } },
			responseParts: [{ kind: ResponsePartKind.Markdown, id: 'm1', content: 'ok' }],
			usage: undefined,
			state: TurnState.Complete,
		};
	}

	test('seedTitleFromFirstMessage replaces a provisional title with the first real prompt', async () => {
		const { controller, stateManager, session, db, titleActions } = setup();

		controller.seedProvisionalTitle(session.toString(), 'ls -la');
		await waitForCondition(async () => await db.getMetadata('customTitle') === 'ls -la', 'provisional title should be persisted');
		stateManager.seedDefaultChatTurns(session.toString(), [firstTurn('!ls -la')]);

		controller.seedTitleFromFirstMessage(session.toString(), 'Explain how the build works');
		await waitForCondition(async () => await db.getMetadata('customTitle') === 'Explain how the build works', 'fallback title should replace the provisional title');

		assert.deepStrictEqual({
			title: stateManager.getSessionState(session.toString())?.title,
			titles: titleActions,
			persistedTitle: await db.getMetadata('customTitle'),
		}, {
			title: 'Explain how the build works',
			titles: ['ls -la', 'Explain how the build works'],
			persistedTitle: 'Explain how the build works',
		});
	});

	test('refineTitleFromFirstTurn does not change a locally seeded title', async () => {
		const { controller, stateManager, session, db } = setup();
		controller.seedTitleFromFirstMessage(session.toString(), 'Add dark mode toggle');
		await waitForCondition(async () => await db.getMetadata('customTitle') === 'Add dark mode toggle', 'fallback title should be persisted');

		stateManager.seedDefaultChatTurns(session.toString(), [firstTurn('Add dark mode toggle')]);
		controller.refineTitleFromFirstTurn(session.toString());
		await Promise.resolve();

		assert.deepStrictEqual({
			title: stateManager.getSessionState(session.toString())?.title,
			persistedTitle: await db.getMetadata('customTitle'),
		}, {
			title: 'Add dark mode toggle',
			persistedTitle: 'Add dark mode toggle',
		});
	});

	test('generateForkedTitle leaves the inherited fallback title', async () => {
		const { controller, stateManager, session, db, titleActions } = setup('Forked: Source title');

		stateManager.seedDefaultChatTurns(session.toString(), [firstTurn('Add dark mode toggle')]);
		controller.generateForkedTitle(session.toString(), undefined, stateManager.getSessionState(session.toString())!.turns, 'Forked: Source title', 'Source title');
		await Promise.resolve();

		assert.deepStrictEqual({
			title: stateManager.getSessionState(session.toString())?.title,
			titles: titleActions,
			persistedTitle: await db.getMetadata('customTitle'),
		}, {
			title: 'Forked: Source title',
			titles: [],
			persistedTitle: undefined,
		});
	});
});
