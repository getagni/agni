/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../../base/test/common/utils.js';
import { observableValue } from '../../../../../../../base/common/observable.js';
import { URI } from '../../../../../../../base/common/uri.js';
import { ChatModeKind } from '../../../../common/constants.js';
import { ChatMode, IChatMode } from '../../../../common/chatModes.js';
import { filterBuiltinModesForVisibleIds, filterCustomModesForVisibleIds, isModeAllowedByVisibleIds } from '../../../../browser/widget/input/modePickerModeFilter.js';
import { getOpenChatActionIdForMode } from '../../../../browser/actions/chatActions.js';
import { Target } from '../../../../common/promptSyntax/promptTypes.js';

function createCustomMode(name: string, agents?: readonly string[]): IChatMode {
	return {
		id: URI.parse(`vscode-chat-mode://custom/${name}`).toString(),
		kind: undefined,
		isBuiltin: false,
		name: observableValue('name', name),
		label: observableValue('label', name),
		description: observableValue('description', ''),
		icon: observableValue('icon', undefined),
		target: observableValue('target', Target.Undefined),
		agents: observableValue('agents', agents),
	} as unknown as IChatMode;
}

suite('ModePickerModeFilter', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('when visibleModeIds is unset, all modes are allowed', () => {
		assert.strictEqual(isModeAllowedByVisibleIds(ChatMode.Ask, undefined, ChatMode.Ask.id), true);
	});

	test('filters builtin modes to visibleModeIds', () => {
		const visibleModeIds = [ChatModeKind.Agent, 'plan'];
		const filtered = filterBuiltinModesForVisibleIds(
			[ChatMode.Ask, ChatMode.Agent, ChatMode.Edit],
			visibleModeIds,
			ChatMode.Ask.id,
		);
		assert.deepStrictEqual(filtered.map((mode: IChatMode) => mode.id), [ChatMode.Ask.id, ChatMode.Agent.id]);
	});

	test('includes scoped custom plan mode', () => {
		const planMode = createCustomMode('plan', ['core-agent.hello']);
		const visibleModeIds = [ChatModeKind.Agent, 'plan'];
		const filtered = filterCustomModesForVisibleIds(
			[planMode, createCustomMode('other')],
			visibleModeIds,
			ChatMode.Agent.id,
			'core-agent.hello',
		);
		assert.strictEqual(filtered.length, 1);
		assert.strictEqual(filtered[0]?.name.get(), 'plan');
	});

	test('picker action ids are command ids, not mode ids', () => {
		assert.notStrictEqual(getOpenChatActionIdForMode(ChatMode.Agent), ChatMode.Agent.id);
		assert.notStrictEqual(getOpenChatActionIdForMode(createCustomMode('plan')), createCustomMode('plan').id);
	});
});
