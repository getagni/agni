/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { buildSafetySection } from '../../../common/harness/prompts/sections/safety.js';
import { buildToolUseSection } from '../../../common/harness/prompts/sections/toolUse.js';

suite('CoreAgent prompt sections', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('safety section includes destructive action guidance', () => {
		assert.match(buildSafetySection(), /destructive|irreversible/i);
	});

	test('toolUse section prefers dedicated tools over terminal', () => {
		assert.match(buildToolUseSection({ mode: 'agent' }), /read_file.*grep_search/s);
	});
});
