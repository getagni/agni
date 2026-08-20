import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../../base/test/common/utils.js';
import { getChatExecuteToolbarDisplay } from '../../../../browser/widget/input/chatExecuteToolbarVisibility.js';

suite('getChatExecuteToolbarDisplay', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('hides the execute toolbar when no request is active', () => {
		assert.strictEqual(getChatExecuteToolbarDisplay(false), 'none');
	});

	test('shows the execute toolbar while a request is active', () => {
		assert.strictEqual(getChatExecuteToolbarDisplay(true), '');
	});
});
