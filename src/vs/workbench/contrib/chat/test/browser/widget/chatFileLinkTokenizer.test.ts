/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { MarkdownString } from '../../../../../../base/common/htmlContent.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { ChatContentMarkdownRenderer } from '../../../browser/widget/chatContentMarkdownRenderer.js';
import { workbenchInstantiationService } from '../../../../../test/browser/workbenchTestServices.js';

suite('ChatFileLinkTokenizer', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	let renderer: ChatContentMarkdownRenderer;

	setup(() => {
		const instantiationService = store.add(workbenchInstantiationService(undefined, store));
		renderer = instantiationService.createInstance(ChatContentMarkdownRenderer);
	});

	function links(md: string): string[] {
		const result = store.add(renderer.render(new MarkdownString(md, { isTrusted: true })));
		// The markdown renderer clears `href` and puts the target on `data-href`
		// so clicks go through the opener instead of the browser.
		return Array.from(result.element.querySelectorAll('a'))
			.map(a => a.dataset.href ?? '')
			.filter(href => href.startsWith('chat-file-link://'));
	}

	test('links a bare file mention', () => {
		assert.deepStrictEqual(links('Edit src/vs/foo.ts to fix it.'), ['chat-file-link:///src/vs/foo.ts']);
	});

	test('links a file mention with a line number', () => {
		assert.deepStrictEqual(links('See src/vs/foo.ts:42 for details.'), ['chat-file-link:///src/vs/foo.ts:42']);
	});

	test('links a file mention with line and column', () => {
		assert.deepStrictEqual(links('See src/vs/foo.ts:42:10 for details.'), ['chat-file-link:///src/vs/foo.ts:42:10']);
	});

	test('links a relative ./ path', () => {
		assert.deepStrictEqual(links('Open ./relative/file.ts please.'), ['chat-file-link:///relative/file.ts']);
	});

	test('links a file mention next to other markdown', () => {
		assert.deepStrictEqual(links('**Edit** src/vs/foo.ts to fix it.'), ['chat-file-link:///src/vs/foo.ts']);
	});

	test('does not link plain words without an extension', () => {
		assert.deepStrictEqual(links('This is just a sentence about foo and bar.'), []);
	});

	test('does not link dotted prose abbreviations', () => {
		assert.deepStrictEqual(links('Use a supported format, e.g. JSON, i.e. an object.'), []);
	});

	test('links a file with a one-character extension', () => {
		assert.deepStrictEqual(links('Edit main.c to fix it.'), ['chat-file-link:///main.c']);
	});

	test('does not link content inside a code span', () => {
		assert.deepStrictEqual(links('Use `src/vs/foo.ts` carefully.'), []);
	});

	test('does not link an https URL', () => {
		assert.deepStrictEqual(links('Visit https://example.com/file.ts now.'), []);
	});
});
