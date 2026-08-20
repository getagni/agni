import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { CORE_AGENT_INDEX_FILE_MAX_BYTES } from '../../../common/coreAgentConstants.js';
import { tryFormatFileSkeleton } from '../../../common/codeIndex/tryFormatFileSkeleton.js';
import { FakeIndexNode, ident } from './fakeIndexNode.js';

suite('tryFormatFileSkeleton', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('returns skeleton from parsed tree', async () => {
		const root = new FakeIndexNode('program', '', 1, 5);
		const fn = new FakeIndexNode('function_declaration', 'function main() {}', 1, 3);
		fn.add(ident('main', 1), 'name');
		fn.add(new FakeIndexNode('formal_parameters', '()', 1), 'parameters');
		root.add(fn);
		const skeleton = await tryFormatFileSkeleton({
			filePath: 'src/foo.ts',
			text: 'function main() {}',
			size: 20,
			parser: { async parse() { return root; } },
		});
		assert.match(skeleton ?? '', /fns:/);
		assert.match(skeleton ?? '', /main\(\) \[1-3\]/);
	});

	test('returns undefined for unsupported extensions', async () => {
		let parsed = false;
		const skeleton = await tryFormatFileSkeleton({
			filePath: 'src/foo.json',
			text: '{}',
			size: 2,
			parser: {
				async parse() {
					parsed = true;
					return undefined;
				},
			},
		});
		assert.strictEqual(skeleton, undefined);
		assert.strictEqual(parsed, false);
	});

	test('returns undefined for oversized files', async () => {
		let parsed = false;
		const skeleton = await tryFormatFileSkeleton({
			filePath: 'src/foo.ts',
			text: 'function main() {}',
			size: CORE_AGENT_INDEX_FILE_MAX_BYTES + 1,
			parser: {
				async parse() {
					parsed = true;
					return undefined;
				},
			},
		});
		assert.strictEqual(skeleton, undefined);
		assert.strictEqual(parsed, false);
	});

	test('returns undefined when parse fails', async () => {
		const skeleton = await tryFormatFileSkeleton({
			filePath: 'src/foo.ts',
			text: 'function main() {}',
			size: 20,
			parser: { async parse() { return undefined; } },
		});
		assert.strictEqual(skeleton, undefined);
	});

	test('returns undefined when skeleton is empty', async () => {
		const root = new FakeIndexNode('program', '', 1, 2);
		const skeleton = await tryFormatFileSkeleton({
			filePath: 'src/foo.ts',
			text: '',
			size: 1,
			parser: { async parse() { return root; } },
		});
		assert.strictEqual(skeleton, undefined);
	});
});
