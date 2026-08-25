/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { buildChatFileLinkUri, CHAT_FILE_LINK_SCHEME, parseChatFileLinkUri } from '../../common/chatFileLink.js';
import { URI } from '../../../../base/common/uri.js';

suite('chatFileLink', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('builds and parses a round-trip path', () => {
		const link = buildChatFileLinkUri('src/vs/foo.ts');
		assert.strictEqual(parseChatFileLinkUri(link), 'src/vs/foo.ts');
	});

	test('preserves spaces and subpaths', () => {
		const link = buildChatFileLinkUri('src/some folder/file.ts');
		assert.strictEqual(parseChatFileLinkUri(link), 'src/some folder/file.ts');
	});

	test('parses a URI instance', () => {
		const link = buildChatFileLinkUri('a/b/c.ts');
		assert.strictEqual(parseChatFileLinkUri(URI.parse(link)), 'a/b/c.ts');
	});

	test('returns undefined for other schemes', () => {
		assert.strictEqual(parseChatFileLinkUri('https://example.com/foo.ts'), undefined);
		assert.strictEqual(parseChatFileLinkUri(URI.parse('file:///foo.ts')), undefined);
	});

	test('scheme constant', () => {
		assert.strictEqual(CHAT_FILE_LINK_SCHEME, 'chat-file-link');
		assert.strictEqual(buildChatFileLinkUri('x.ts'), 'chat-file-link:///x.ts');
	});

	test('preserves a line-column suffix in the href', () => {
		assert.strictEqual(buildChatFileLinkUri('src/vs/foo.ts:42:10'), 'chat-file-link:///src/vs/foo.ts:42:10');
		assert.strictEqual(parseChatFileLinkUri(buildChatFileLinkUri('src/vs/foo.ts:42:10')), 'src/vs/foo.ts:42:10');
	});
});
