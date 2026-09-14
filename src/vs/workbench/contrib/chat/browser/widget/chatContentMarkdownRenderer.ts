/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, reset } from '../../../../../base/browser/dom.js';
import { IRenderedMarkdown, MarkdownRenderOptions } from '../../../../../base/browser/markdownRenderer.js';
import { getDefaultHoverDelegate } from '../../../../../base/browser/ui/hover/hoverDelegateFactory.js';
import { IMarkdownString } from '../../../../../base/common/htmlContent.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { type MarkedExtension, type Tokens } from '../../../../../base/common/marked/marked.js';
import { IMarkdownRenderer, IMarkdownRendererService } from '../../../../../platform/markdown/browser/markdownRenderer.js';
import { ILanguageService } from '../../../../../editor/common/languages/language.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IHoverService } from '../../../../../platform/hover/browser/hover.js';
import { IOpenerService } from '../../../../../platform/opener/common/opener.js';
import product from '../../../../../platform/product/common/product.js';
import { Schemas } from '../../../../../base/common/network.js';
import { AGENT_HOST_SCHEME } from '../../../../../platform/agentHost/common/agentHostUri.js';
import { AGENT_HOST_SESSION_LINK_SCHEME } from '../../../../../platform/agentHost/common/openSessionLink.js';
import { buildChatFileLinkUri, CHAT_FILE_LINK_SCHEME } from '../../../../../platform/agentHost/common/chatFileLink.js';

const _remoteImageDisallowed = () => false;

const nonPlainTextMarkdownSyntax = /[\\`*_[\]<>|&$]/;
const gfmAutolink = /\b(?:https?:\/\/|www\.)/i;
const gfmStrikethrough = /~~/;
const blockMarkdownSyntax = /(^|\n)\s{0,3}(?:#{1,6}\s|>\s?|[-+]\s|\d+[.)]\s|---+\s*$)/;

const literalSingleTildeExtension: MarkedExtension = {
	extensions: [{
		name: 'literalSingleTilde',
		level: 'inline',
		tokenizer: source => {
			if (source[0] === '~' && source[1] !== '~') {
				return { type: 'text', raw: '~', text: '~' };
			}
			return undefined;
		},
	}]
};

/**
 * Matches a bare file mention such as `file.ts`, `src/vs/foo.ts`,
 * `src/vs/foo.ts:42`, `src/vs/foo.ts:42:10`, or `./relative/file.ts`.
 *
 * The pattern requires a `.` + extension so plain words (`foo`, `see`) are
 * never treated as files. Dotted prose abbreviations with single-character
 * segments (`e.g`, `i.e`) are excluded while one-character file extensions
 * (`main.c`) remain valid. The lookbehind `(?<![/:@\w.])` keeps the match from
 * landing inside a URL (`https://example.com/file.ts`) or gluing onto a
 * preceding word/extension, and the prefix group only accepts `./` / `../`
 * (not a bare `/` that is really part of `//` in a URL). Path characters are
 * limited to `[\w@\-./]` so the pattern naturally refuses to start inside code
 * spans (backticks) or markdown links (`[]()`) - those characters are not path
 * chars, so the match never lands at index 0 there and marked's own tokenizers
 * handle them instead.
 *
 * Group 1 is an optional `./` / `../` prefix; group 2 is the path plus an
 * optional `:line[:col]` suffix. The lookahead lets a single trailing
 * punctuation mark sit after the path without being swallowed.
 */
const filePathPattern = /(?<![/:@\w.])(?!\w\.\w(?=[.,;:!?)\]]?(?:\s|$)))(\.?\.?\/)?([\w@\-./]+?\.[\w]+(?::\d+(?::\d+)?)?)(?=[.,;:!?)\]]?(?:\s|$))/;

function matchFilePath(src: string): RegExpExecArray | null {
	// Only consider matches that start at the beginning of `src`: marked tries
	// inline extensions before `inlineText`, so when the path is at position 0
	// we emit the link directly; otherwise we return `undefined` and let
	// `inlineText` (clipped via `start`) consume the prefix first.
	const match = filePathPattern.exec(src);
	return match && match.index === 0 ? match : null;
}

/**
 * A marked.js inline tokenizer that turns bare file mentions in chat model
 * output into clickable `chat-file-link://` links. The actual workspace
 * resolution happens in the opener registered by the file-link contribution.
 */
const chatFileLinkExtension: MarkedExtension = {
	extensions: [{
		name: 'chatFileLink',
		level: 'inline',
		start(src) {
			const match = filePathPattern.exec(src);
			return match ? match.index : undefined;
		},
		tokenizer: source => {
			const match = matchFilePath(source);
			if (!match) {
				return undefined;
			}
			const prefix = match[1] ?? '';
			const pathWithLine = match[2];
			if (!pathWithLine) {
				return undefined;
			}
			// The visible link text keeps the original `./` / `../` prefix, but
			// the href carries a normalized workspace-relative path (prefix
			// stripped) so the opener can resolve it cleanly. An optional
			// `:line[:col]` suffix is preserved in the href so the opener can
			// position the cursor.
			const linkToken: Tokens.Generic = {
				type: 'link',
				raw: prefix + pathWithLine,
				href: buildChatFileLinkUri(pathWithLine),
				title: null,
				text: prefix + pathWithLine,
				tokens: [{ type: 'text', raw: prefix + pathWithLine, text: prefix + pathWithLine }],
			};
			return linkToken;
		},
	}]
};

function renderPlainTextMarkdown(markdown: IMarkdownString, outElement?: HTMLElement): IRenderedMarkdown | undefined {
	const value = markdown.value;
	if (!value || value.includes('\n') || nonPlainTextMarkdownSyntax.test(value) || gfmAutolink.test(value) || gfmStrikethrough.test(value) || blockMarkdownSyntax.test(value)) {
		return undefined;
	}
	// File mentions need the marked tokenizer (chatFileLinkExtension), so they
	// must not take the plaintext fast path even when the rest of the string
	// has no markdown syntax.
	if (filePathPattern.test(value)) {
		return undefined;
	}

	const element = outElement ?? $('div');
	element.classList.add('rendered-markdown');
	reset(element, $('p', undefined, value.length > 100_000 ? `${value.substr(0, 100_000)}…` : value));
	return {
		element,
		dispose: () => { }
	};
}

export const allowedChatMarkdownHtmlTags = Object.freeze([
	'b',
	'blockquote',
	'br',
	'code',
	'del',
	'em',
	'h1',
	'h2',
	'h3',
	'h4',
	'h5',
	'h6',
	'hr',
	'i',
	'ins',
	'li',
	'ol',
	'p',
	'pre',
	's',
	'strong',
	'sub',
	'sup',
	'table',
	'tbody',
	'td',
	'th',
	'thead',
	'tr',
	'ul',
	'a',
	'img',

	// TODO@roblourens when we sanitize attributes in markdown source, we can ban these elements at that step. microsoft/vscode-copilot#5091
	// Not in the official list, but used for codicons and other vscode markdown extensions
	'span',
	'div',

	'input', // Allowed for rendering checkboxes. Other types of inputs are removed and the inputs are always disabled
]);

export function getChatMarkdownRenderOptions(options?: MarkdownRenderOptions): MarkdownRenderOptions {
	const markedExtensions = options?.markedExtensions ?? [];
	const augmentedExtensions = markedExtensions.includes(chatFileLinkExtension) && markedExtensions.includes(literalSingleTildeExtension)
		? markedExtensions
		: [...markedExtensions, literalSingleTildeExtension, chatFileLinkExtension];
	return {
		...options,
		markedExtensions: augmentedExtensions,
		sanitizerConfig: {
			replaceWithPlaintext: true,
			allowedTags: {
				override: allowedChatMarkdownHtmlTags,
			},
			...options?.sanitizerConfig,
			allowedLinkSchemes: { augment: [product.urlProtocol, 'copilot-skill', Schemas.vscodeBrowser, AGENT_HOST_SCHEME, AGENT_HOST_SESSION_LINK_SCHEME, CHAT_FILE_LINK_SCHEME] },
			remoteImageIsAllowed: _remoteImageDisallowed,
		}
	};
}

/**
 * This wraps the MarkdownRenderer and applies sanitizer options needed for chat content.
 */
export class ChatContentMarkdownRenderer implements IMarkdownRenderer {
	constructor(
		@ILanguageService languageService: ILanguageService,
		@IOpenerService openerService: IOpenerService,
		@IConfigurationService configurationService: IConfigurationService,
		@IHoverService private readonly hoverService: IHoverService,
		@IMarkdownRendererService private readonly markdownRendererService: IMarkdownRendererService,
	) { }

	render(markdown: IMarkdownString, options?: MarkdownRenderOptions, outElement?: HTMLElement): IRenderedMarkdown {
		const plainTextResult = renderPlainTextMarkdown(markdown, outElement);
		if (plainTextResult) {
			return plainTextResult;
		}

		options = getChatMarkdownRenderOptions(options);

		const mdWithBody: IMarkdownString = (markdown && markdown.supportHtml) ?
			{
				...markdown,

				// dompurify uses DOMParser, which strips leading comments. Wrapping it all in 'body' prevents this.
				// The \n\n prevents marked.js from parsing the body contents as just text in an 'html' token, instead of actual markdown.
				value: `<body>\n\n${markdown.value}\n\n</body>`,
			}
			: markdown;
		const result = this.markdownRendererService.render(mdWithBody, options, outElement);

		// In some cases, the renderer can return top level text nodes  but our CSS expects
		// all text to be in a <p> for margin to be applied properly.
		// So just normalize it.
		result.element.normalize();
		for (const child of result.element.childNodes) {
			if (child.nodeType === Node.TEXT_NODE && child.textContent?.trim()) {
				child.replaceWith($('p', undefined, child.textContent));
			}
		}
		return this.attachCustomHover(result);
	}

	private attachCustomHover(result: IRenderedMarkdown): IRenderedMarkdown {
		const store = new DisposableStore();
		// eslint-disable-next-line no-restricted-syntax
		result.element.querySelectorAll('a').forEach((element) => {
			if (element.title) {
				const title = element.title;
				element.title = '';
				store.add(this.hoverService.setupManagedHover(getDefaultHoverDelegate('element'), element, title));
			}
		});

		return {
			element: result.element,
			dispose: () => {
				result.dispose();
				store.dispose();
			}
		};
	}
}
