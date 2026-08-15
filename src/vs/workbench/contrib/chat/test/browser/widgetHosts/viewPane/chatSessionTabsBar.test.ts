import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../../base/test/common/utils.js';
import { URI } from '../../../../../../../base/common/uri.js';
import { ChatEditorTitleMaxLength } from '../../../../common/constants.js';
import { getChatSessionTabLabel, selectSessionsForTabs, shouldAppendUntitledActiveTab } from '../../../../browser/widgetHosts/viewPane/chatSessionTabsBar.js';

suite('chatSessionTabsBar helpers', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('tab label uses the first-line heading, truncated to the editor shorthand length', () => {
		assert.strictEqual(getChatSessionTabLabel('Fix login bug'), 'Fix login bug');
		assert.strictEqual(getChatSessionTabLabel('line one\nline two'), 'line one');
		assert.strictEqual(getChatSessionTabLabel('   '), 'Chat');
		assert.strictEqual(getChatSessionTabLabel(undefined), 'Chat');

		const long = 'a'.repeat(ChatEditorTitleMaxLength + 20);
		const short = getChatSessionTabLabel(long);
		assert.ok(short.startsWith('a'.repeat(ChatEditorTitleMaxLength)));
		assert.ok(short.length <= ChatEditorTitleMaxLength + 1);
	});

	test('selectSessionsForTabs puts the newest session on the right', () => {
		const sessions = [
			{ id: 'new', archived: false, created: 300 },
			{ id: 'old', archived: false, created: 100 },
			{ id: 'mid', archived: false, created: 200 },
			{ id: 'archived', archived: true, created: 400 },
		].map(s => ({
			id: s.id,
			isArchived: () => s.archived,
			timing: { created: s.created },
		}));

		assert.deepStrictEqual(selectSessionsForTabs(sessions).map(s => s.id), ['old', 'mid', 'new']);
	});

	test('selectSessionsForTabs keeps the most recent sessions when over the cap', () => {
		const sessions = [1, 2, 3, 4, 5].map(n => ({
			id: String(n),
			isArchived: () => false,
			timing: { created: n },
		}));
		assert.deepStrictEqual(selectSessionsForTabs(sessions, 3).map(s => s.id), ['3', '4', '5']);
	});

	test('shouldAppendUntitledActiveTab when the active session is not yet in the list', () => {
		const listed = [URI.parse('chat://session/a'), URI.parse('chat://session/b')];
		assert.strictEqual(shouldAppendUntitledActiveTab(listed, URI.parse('chat://session/untitled')), true);
		assert.strictEqual(shouldAppendUntitledActiveTab(listed, listed[0]), false);
		assert.strictEqual(shouldAppendUntitledActiveTab(listed, undefined), false);
		assert.strictEqual(shouldAppendUntitledActiveTab([], URI.parse('chat://session/untitled')), true);
	});
});
