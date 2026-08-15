import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { IndexChildKind, IndexSection, newImportEntry, newItemEntry } from '../../../common/codeIndex/indexEntries.js';
import { formatRange, truncatedMsg } from '../../../common/codeIndex/indexNodeUtils.js';
import { formatSkeleton, ranged } from '../../../common/codeIndex/skeletonFormatter.js';

suite('codeIndex skeletonFormatter', () => {
	ensureNoDisposablesAreLeakedInTestSuite();
	test('returns empty string for no entries', () => {
		assert.strictEqual(formatSkeleton([]), '');
	});

	test('collapses rust-style imports into a trie', () => {
		const entries = [
			newImportEntry({ startLine: 1, endLine: 1 }, [['std', 'io']]),
			newImportEntry({ startLine: 2, endLine: 2 }, [['std', 'fs']]),
			newImportEntry({ startLine: 3, endLine: 3 }, [['clap', 'Parser']]),
		];
		assert.strictEqual(formatSkeleton(entries, { importSeparator: '::' }), [
			'imports: [1-3]',
			' clap::Parser',
			' std::{fs, io}',
			'',
		].join('\n'));
	});

	test('formats types and functions with line ranges', () => {
		const structEntry = newItemEntry(IndexSection.Type, { startLine: 5, endLine: 9 }, 'struct Args');
		structEntry.attrs = ['#[derive(Parser)]'];
		structEntry.children = ['paths: Vec<PathBuf>', 'lines: bool'];
		const fn = newItemEntry(IndexSection.Function, { startLine: 11, endLine: 13 }, 'count_words(text: &str) -> usize');
		assert.strictEqual(formatSkeleton([structEntry, fn]), [
			'types:',
			'  #[derive(Parser)]',
			'  struct Args [5-9]',
			'   paths: Vec<PathBuf>',
			'   lines: bool',
			'',
			'fns:',
			'  count_words(text: &str) -> usize [11-13]',
			'',
		].join('\n'));
	});

	test('truncates extra fields and tags the remainder', () => {
		const entry = newItemEntry(IndexSection.Type, { startLine: 1, endLine: 20 }, 'struct Big');
		entry.children = ['a: i32', 'b: i32', truncatedMsg(10)];
		const out = formatSkeleton([entry]);
		assert.match(out, /\[2 more truncated\]/);
	});

	test('formats ranged children for methods', () => {
		const impl = newItemEntry(IndexSection.Impl, { startLine: 10, endLine: 20 }, 'Config');
		impl.children = [ranged('new() -> Self', formatRange(12, 14))];
		assert.match(formatSkeleton([impl]), /new\(\) -> Self \[12-14\]/);
	});

	test('formats brief children as csv', () => {
		const enm = newItemEntry(IndexSection.Type, { startLine: 1, endLine: 4 }, 'enum Color');
		enm.childKind = IndexChildKind.Brief;
		enm.children = ['Red', 'Green', 'Blue'];
		assert.match(formatSkeleton([enm]), / Red, Green, Blue/);
	});

	test('emits tests range without listing each test', () => {
		const fn = newItemEntry(IndexSection.Function, { startLine: 1, endLine: 3 }, 'main()');
		assert.strictEqual(formatSkeleton([fn], { testLines: [8, 20] }), [
			'fns:',
			'  main() [1-3]',
			'',
			'tests: [8-20]',
			'',
		].join('\n'));
	});
});
