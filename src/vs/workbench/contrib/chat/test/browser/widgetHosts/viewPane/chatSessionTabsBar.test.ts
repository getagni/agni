import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../../base/test/common/utils.js';
import { URI } from '../../../../../../../base/common/uri.js';
import { ChatEditorTitleMaxLength } from '../../../../common/constants.js';
import { closeSessionTab, getChatSessionTabLabel, mergeSessionTabs, type IChatSessionTabItem, type IChatSessionTabSource } from '../../../../browser/widgetHosts/viewPane/chatSessionTabsBar.js';

function session(id: string, created: number, options?: { archived?: boolean; label?: string }): IChatSessionTabSource & { id: string } {
	return {
		id,
		resource: URI.parse(`chat://session/${id}`),
		label: options?.label ?? id,
		isArchived: () => !!options?.archived,
		timing: { created },
	};
}

function ids(tabs: readonly IChatSessionTabItem[]): string[] {
	return tabs.map(tab => tab.resource.path.replace(/^\//, ''));
}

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

	test('first paint puts the newest session on the right', () => {
		const tabs = mergeSessionTabs([], [
			session('new', 300),
			session('old', 100),
			session('mid', 200),
			session('archived', 400, { archived: true }),
		]);
		assert.deepStrictEqual(ids(tabs), ['old', 'mid', 'new']);
	});

	test('first paint keeps the most recent sessions when over the cap', () => {
		const sessions = [1, 2, 3, 4, 5].map(n => session(String(n), n));
		assert.deepStrictEqual(ids(mergeSessionTabs([], sessions, undefined, 3)), ['3', '4', '5']);
	});

	test('does not rearrange existing tabs when created times change', () => {
		const previous = mergeSessionTabs([], [session('a', 100), session('b', 200), session('c', 300)]);
		const resorted = mergeSessionTabs(previous, [
			session('c', 50),
			session('a', 999),
			session('b', 10),
		]);
		assert.deepStrictEqual(ids(resorted), ['a', 'b', 'c']);
	});

	test('keeps an untitled tab after switching to another session', () => {
		const listed = [session('alpha', 100, { label: 'Alpha' })];
		const untitled = URI.parse('chat://session/untitled');
		const withUntitled = mergeSessionTabs([], listed, untitled);
		assert.deepStrictEqual(ids(withUntitled), ['alpha', 'untitled']);
		assert.strictEqual(withUntitled[1].untitled, true);
		assert.strictEqual(withUntitled[1].label, 'New Chat');

		const afterClick = mergeSessionTabs(withUntitled, listed, listed[0].resource);
		assert.deepStrictEqual(ids(afterClick), ['alpha', 'untitled']);
		assert.strictEqual(afterClick[1].untitled, true);
	});

	test('appends an activated session that was not already open, on the right', () => {
		const previous = mergeSessionTabs([], [session('old', 100), session('mid', 200)]);
		const brandNew = session('brand-new', 50);
		const next = mergeSessionTabs(previous, [brandNew, session('old', 100), session('mid', 200)], brandNew.resource);
		assert.deepStrictEqual(ids(next), ['old', 'mid', 'brand-new']);
	});

	test('does not import extra history sessions into an already-open strip', () => {
		const open = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(n => session(String(n), n));
		const previous = mergeSessionTabs([], open);
		const history = [11, 12, 13, 14, 15, 16, 17, 18, 19, 20].map(n => session(String(n), n + 1000));
		const afterClick = mergeSessionTabs(previous, [...open, ...history], open[4].resource, 12);
		assert.deepStrictEqual(ids(afterClick), ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10']);
	});

	test('does not repopulate model sessions after the last tab is closed', () => {
		const listed = [session('closed', 100)];
		assert.deepStrictEqual(ids(mergeSessionTabs([], listed, undefined, 12, false)), []);
	});

	test('closing the active tab selects its right-hand neighbor', () => {
		const tabs = mergeSessionTabs([], [session('a', 100), session('b', 200), session('c', 300)]);
		const result = closeSessionTab(tabs, tabs[1].resource, tabs[1].resource);
		assert.deepStrictEqual(ids(result.tabs), ['a', 'c']);
		assert.strictEqual(result.active?.toString(), tabs[2].resource.toString());
	});

	test('closing the rightmost active tab selects its left-hand neighbor', () => {
		const tabs = mergeSessionTabs([], [session('a', 100), session('b', 200)]);
		const result = closeSessionTab(tabs, tabs[1].resource, tabs[1].resource);
		assert.deepStrictEqual(ids(result.tabs), ['a']);
		assert.strictEqual(result.active?.toString(), tabs[0].resource.toString());
	});

	test('closing an inactive tab preserves the active tab', () => {
		const tabs = mergeSessionTabs([], [session('a', 100), session('b', 200)]);
		const result = closeSessionTab(tabs, tabs[0].resource, tabs[1].resource);
		assert.deepStrictEqual(ids(result.tabs), ['b']);
		assert.strictEqual(result.active?.toString(), tabs[1].resource.toString());
	});

	test('closing the final tab leaves no active tab to reopen', () => {
		const tabs = mergeSessionTabs([], [session('only', 100)]);
		const result = closeSessionTab(tabs, tabs[0].resource, tabs[0].resource);
		assert.deepStrictEqual(result.tabs, []);
		assert.strictEqual(result.active, undefined);
	});

	test('clicking a tab does not move it into the first slot', () => {
		const open = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(n => session(String(n), n));
		const previous = mergeSessionTabs([], open);
		const history = Array.from({ length: 20 }, (_, i) => session(`h${i}`, 2000 + i));
		const clicked = open[6];
		const afterClick = mergeSessionTabs(previous, [...open, ...history], clicked.resource, 12);
		assert.strictEqual(ids(afterClick)[0], '1');
		assert.strictEqual(ids(afterClick)[6], '7');
		assert.deepStrictEqual(ids(afterClick), ids(previous));
	});

	test('promotes an untitled tab in place when the session appears in the model', () => {
		const listed = [session('alpha', 100, { label: 'Alpha' })];
		const untitled = URI.parse('chat://session/beta');
		const previous = mergeSessionTabs([], listed, untitled);
		const promoted = mergeSessionTabs(previous, [
			session('alpha', 100, { label: 'Alpha' }),
			session('beta', 200, { label: 'Beta heading' }),
		]);
		assert.deepStrictEqual(ids(promoted), ['alpha', 'beta']);
		assert.strictEqual(promoted[1].untitled, false);
		assert.strictEqual(promoted[1].label, 'Beta heading');
	});

	test('drops archived sessions but not the active tab', () => {
		const previous = mergeSessionTabs([], [session('keep', 100), session('gone', 200)]);
		const next = mergeSessionTabs(previous, [session('keep', 100), session('gone', 200, { archived: true })]);
		assert.deepStrictEqual(ids(next), ['keep']);
	});

	test('keeps a listed tab that temporarily vanished from the model', () => {
		const previous = mergeSessionTabs([], [
			session('alpha', 100, { label: 'Alpha' }),
			session('beta', 200, { label: 'Beta' }),
		]);
		const afterVanish = mergeSessionTabs(previous, [session('beta', 200, { label: 'Beta' })]);
		assert.deepStrictEqual(ids(afterVanish), ['alpha', 'beta']);
		assert.strictEqual(afterVanish[0].label, 'Alpha');
	});
});
