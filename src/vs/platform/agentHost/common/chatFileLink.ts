/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { URI } from '../../../base/common/uri.js';

/**
 * Dedicated URI scheme for "open this file" links surfaced in chat model output.
 *
 * When the chat markdown renderer encounters a bare file mention such as
 * `file.ts` or `src/vs/foo.ts`, it rewrites it into an `<a>` link using this
 * scheme. A single stable scheme keeps the chat markdown allow-list minimal
 * and lets the windows register one opener that resolves the (possibly
 * ambiguous) path against the workspace and opens it in the editor.
 *
 * Shape: `chat-file-link:///<path>` — the workspace-relative path is carried
 * as the URI path, URL-encoded so slashes and spaces survive.
 */
export const CHAT_FILE_LINK_SCHEME = 'chat-file-link';

/** Builds a {@link CHAT_FILE_LINK_SCHEME} link for a workspace-relative path. */
export function buildChatFileLinkUri(path: string): string {
	// Built as a string rather than `URI.toString()`: vscode's formatter omits
	// the `//` when there is no authority, which would produce `chat-file-link:/path`
	// instead of the documented `chat-file-link:///path`. `encodeURI` keeps
	// slashes and `:line[:col]` suffixes intact while escaping spaces.
	return `${CHAT_FILE_LINK_SCHEME}:///${encodeURI(path)}`;
}

/**
 * Recovers the file path carried by a {@link CHAT_FILE_LINK_SCHEME} link, or
 * `undefined` when the URI is not such a link. The returned path is
 * workspace-relative (no leading slash).
 */
export function parseChatFileLinkUri(uri: URI | string): string | undefined {
	const parsed = typeof uri === 'string' ? URI.parse(uri) : uri;
	if (parsed.scheme !== CHAT_FILE_LINK_SCHEME) {
		return undefined;
	}
	const path = parsed.path.replace(/^\//, '');
	return path || undefined;
}
