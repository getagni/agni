import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import {
	formatNotFoundHint,
	formatOccurrenceSnippets,
	formatSuccessfulReplacementDetails,
	lineNumberAtOffset,
} from '../../../common/tools/coreAgentEditPreview.js';

suite('CoreAgent edit preview', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const file = [
		'line1',
		'function foo() {',
		'\tconst x = 1;',
		'\tconst y = 2;',
		'}',
		'line6',
	].join('\n');

	test('lineNumberAtOffset is 1-based', () => {
		assert.strictEqual(lineNumberAtOffset(file, 0), 1);
		assert.strictEqual(lineNumberAtOffset(file, file.indexOf('const y')), 4);
	});

	test('successful replacement returns a numbered snippet of the new region', () => {
		const oldString = '\tconst y = 2;';
		const newString = '\tconst y = 3;';
		const start = file.indexOf(oldString);
		const updated = file.replace(oldString, newString);
		const snippet = formatSuccessfulReplacementDetails(updated, start, newString);
		assert.match(snippet, /4\|\tconst y = 3;/);
		assert.match(snippet, /2\|function foo/);
		assert.match(snippet, /5\|}/);
	});

	test('multiple matches include a snippet per occurrence', () => {
		const content = 'aaa\nfoo\nbbb\nfoo\nccc';
		const snippets = formatOccurrenceSnippets(content, 'foo');
		assert.match(snippets, /Match 1 at line 2/);
		assert.match(snippets, /Match 2 at line 4/);
		assert.match(snippets, /2\|foo/);
	});

	test('not-found hint shows closest lines when a distinctive substring still exists', () => {
		const hint = formatNotFoundHint(file, '\tconst y = 2;\n\tmissing();');
		assert.match(hint, /Closest lines containing "const y = 2;"/);
		assert.match(hint, /4\|\tconst y = 2;/);
	});

	test('not-found hint tells the model not to re-read when nothing similar exists', () => {
		const hint = formatNotFoundHint(file, 'zzzz-not-in-file');
		assert.match(hint, /No line contains/);
		assert.match(hint, /do not re-read the whole file/i);
	});
});
