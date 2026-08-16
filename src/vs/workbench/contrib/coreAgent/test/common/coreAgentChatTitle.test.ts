import assert from 'assert';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { bufferToStream, VSBuffer } from '../../../../../base/common/buffer.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IRequestContext, IRequestOptions } from '../../../../../base/parts/request/common/request.js';
import { IRequestService } from '../../../../../platform/request/common/request.js';
import { ChatAgentLocation } from '../../../chat/common/constants.js';
import { IChatAgentHistoryEntry } from '../../../chat/common/participants/chatAgents.js';
import {
	CORE_AGENT_TITLE_MODEL_ID,
	buildChatTitleMessages,
	extractFirstUserPrompt,
	generateCoreAgentChatTitle,
	normalizeChatTitle,
	requestCoreAgentChatTitle,
} from '../../common/coreAgentChatTitle.js';

suite('CoreAgent chat title', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	function historyWithPrompt(message: string): IChatAgentHistoryEntry[] {
		return [{
			request: {
				sessionResource: URI.parse('chat:/session'),
				requestId: 'req-1',
				agentId: 'core-agent.hello',
				message,
				variables: { variables: [] },
				location: ChatAgentLocation.Chat,
			},
			response: [],
			result: {},
		}];
	}

	test('extractFirstUserPrompt uses the first history message', () => {
		assert.deepStrictEqual({
			empty: extractFirstUserPrompt([]),
			blank: extractFirstUserPrompt(historyWithPrompt('   ')),
			first: extractFirstUserPrompt(historyWithPrompt('  Explain git rebase  ')),
		}, {
			empty: undefined,
			blank: undefined,
			first: 'Explain git rebase',
		});
	});

	test('normalizeChatTitle strips quotes, filler punctuation, and length', () => {
		assert.deepStrictEqual({
			quoted: normalizeChatTitle('"Git rebase question"'),
			padded: normalizeChatTitle('  Install Python packages.  '),
			empty: normalizeChatTitle('   '),
			refused: normalizeChatTitle('I can\'t assist with that'),
			long: normalizeChatTitle('x'.repeat(120))?.length,
		}, {
			quoted: 'Git rebase question',
			padded: 'Install Python packages',
			empty: undefined,
			refused: undefined,
			long: 80,
		});
	});

	test('buildChatTitleMessages asks for a short title of the user prompt', () => {
		const messages = buildChatTitleMessages('Add a tree view');
		assert.deepStrictEqual({
			roles: messages.map(m => m.role),
			systemMentionsTitle: messages[0]?.content?.includes('ultra-compact titles'),
			userIncludesPrompt: messages[1]?.content?.includes('Add a tree view'),
		}, {
			roles: ['system', 'user'],
			systemMentionsTitle: true,
			userIncludesPrompt: true,
		});
	});

	test('generateCoreAgentChatTitle returns a normalized model title', async () => {
		const calls: string[] = [];
		const title = await generateCoreAgentChatTitle(
			historyWithPrompt('How do I rebase onto main?'),
			async (messages) => {
				calls.push(messages.map(m => m.content).join('\n'));
				return '"Git rebase onto main."';
			},
			CancellationToken.None,
		);
		assert.deepStrictEqual({
			title,
			called: calls.length,
			promptSent: calls[0]?.includes('How do I rebase onto main?'),
		}, {
			title: 'Git rebase onto main',
			called: 1,
			promptSent: true,
		});
	});

	test('generateCoreAgentChatTitle skips empty prompts and failed completions', async () => {
		let called = false;
		const empty = await generateCoreAgentChatTitle([], async () => {
			called = true;
			return 'should not run';
		}, CancellationToken.None);
		const failed = await generateCoreAgentChatTitle(
			historyWithPrompt('Explain closures'),
			async () => {
				throw new Error('network down');
			},
			CancellationToken.None,
		);
		assert.deepStrictEqual({ empty, failed, called }, { empty: undefined, failed: undefined, called: false });
	});

	test('requestCoreAgentChatTitle posts openai/gpt-4o to CUSTOM_LLM_URL without tools', async () => {
		const requests: IRequestOptions[] = [];
		const requestService: Pick<IRequestService, 'request'> = {
			async request(options: IRequestOptions): Promise<IRequestContext> {
				requests.push(options);
				return {
					res: { statusCode: 200, headers: { 'content-type': 'application/json' } },
					stream: bufferToStream(VSBuffer.fromString(JSON.stringify({
						choices: [{ message: { content: 'LinkedList implementation location' } }],
					}))),
				};
			},
		};

		const title = await requestCoreAgentChatTitle(
			requestService as IRequestService,
			{ url: 'https://example.test/v1/chat/completions', token: 'secret-token' },
			buildChatTitleMessages('Where is LinkedList implemented?'),
			CancellationToken.None,
		);

		const body = JSON.parse(requests[0]?.data ?? '{}') as { model?: string; stream?: boolean; tools?: unknown; messages?: unknown[] };
		assert.deepStrictEqual({
			title,
			method: requests[0]?.type,
			url: requests[0]?.url,
			auth: requests[0]?.headers?.['Authorization'],
			model: body.model,
			stream: body.stream,
			tools: body.tools,
			messageCount: body.messages?.length,
		}, {
			title: 'LinkedList implementation location',
			method: 'POST',
			url: 'https://example.test/v1/chat/completions',
			auth: 'Bearer secret-token',
			model: CORE_AGENT_TITLE_MODEL_ID,
			stream: false,
			tools: undefined,
			messageCount: 2,
		});
	});
});
