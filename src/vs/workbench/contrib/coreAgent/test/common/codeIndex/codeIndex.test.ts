import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { indexParsedTree, languageFromFilePath, grammarIdForFile } from '../../../common/codeIndex/codeIndex.js';
import { FakeIndexNode, ident } from './fakeIndexNode.js';

suite('codeIndex language map', () => {
	ensureNoDisposablesAreLeakedInTestSuite();
	test('maps source extensions', () => {
		assert.strictEqual(languageFromFilePath('src/foo.ts'), 'typescript');
		assert.strictEqual(languageFromFilePath('src/foo.tsx'), 'typescript');
		assert.strictEqual(languageFromFilePath('src/foo.py'), 'python');
		assert.strictEqual(languageFromFilePath('src/foo.rs'), 'rust');
		assert.strictEqual(languageFromFilePath('src/foo.json'), undefined);
	});

	test('uses tsx grammar for tsx files', () => {
		assert.strictEqual(grammarIdForFile('a.tsx', 'typescript'), 'tsx');
		assert.strictEqual(grammarIdForFile('a.ts', 'typescript'), 'typescript');
		assert.strictEqual(grammarIdForFile('a.js', 'typescript'), 'typescript');
	});
});

suite('codeIndex typescript extract', () => {
	ensureNoDisposablesAreLeakedInTestSuite();
	test('indexes imports, types, and functions', () => {
		const root = new FakeIndexNode('program', '', 1, 20);
		root.add(new FakeIndexNode('import_statement', 'import { Parser } from \'clap\';', 1));
		const iface = new FakeIndexNode('interface_declaration', 'interface Args {}', 5, 8);
		iface.add(ident('Args', 5), 'name');
		const body = new FakeIndexNode('object_type', '', 5, 8);
		body.add(new FakeIndexNode('property_signature', 'paths: string[]', 6));
		iface.add(body, 'body');
		root.add(iface);
		const fn = new FakeIndexNode('function_declaration', 'function main() {}', 10, 14);
		fn.add(ident('main', 10), 'name');
		fn.add(new FakeIndexNode('formal_parameters', '()', 10), 'parameters');
		root.add(fn);

		assert.strictEqual(indexParsedTree(root, 'typescript'), [
			'imports: [1]',
			' { Parser } from \'clap\'',
			'',
			'types:',
			'  interface Args [5-8]',
			'   paths: string[]',
			'',
			'fns:',
			'  main() [10-14]',
			'',
		].join('\n'));
	});
});

suite('codeIndex python extract', () => {
	ensureNoDisposablesAreLeakedInTestSuite();
	test('indexes imports, classes, and functions', () => {
		const root = new FakeIndexNode('module', '', 1, 20);
		root.add(new FakeIndexNode('import_from_statement', 'from os import path, getenv', 1));
		const cls = new FakeIndexNode('class_definition', 'class Greeter:', 4, 10);
		cls.add(ident('Greeter', 4), 'name');
		const body = new FakeIndexNode('block', '', 5, 10);
		const method = new FakeIndexNode('function_definition', 'def greet(self):', 6, 8);
		method.add(ident('greet', 6), 'name');
		method.add(new FakeIndexNode('parameters', '(self)', 6), 'parameters');
		body.add(method);
		cls.add(body, 'body');
		root.add(cls);
		const fn = new FakeIndexNode('function_definition', 'def main():', 12, 14);
		fn.add(ident('main', 12), 'name');
		fn.add(new FakeIndexNode('parameters', '()', 12), 'parameters');
		root.add(fn);

		const out = indexParsedTree(root, 'python');
		assert.match(out, /imports: \[1\]/);
		assert.match(out, /os\.\{getenv, path\}/);
		assert.match(out, /classes:/);
		assert.match(out, /Greeter \[4-10\]/);
		assert.match(out, /greet\(self\) \[6-8\]/);
		assert.match(out, /fns:/);
		assert.match(out, /main\(\) \[12-14\]/);
	});
});

suite('codeIndex rust extract', () => {
	ensureNoDisposablesAreLeakedInTestSuite();
	test('indexes use, struct fields, and fn signatures', () => {
		const root = new FakeIndexNode('source_file', '', 1, 29);
		const use1 = new FakeIndexNode('use_declaration', 'use clap::Parser;', 1);
		use1.add(new FakeIndexNode('scoped_identifier', 'clap::Parser', 1));
		root.add(use1);
		const use2 = new FakeIndexNode('use_declaration', 'use std::fs;', 3);
		use2.add(new FakeIndexNode('scoped_identifier', 'std::fs', 3));
		root.add(use2);

		const attr = new FakeIndexNode('attribute_item', '#[derive(Parser)]', 5);
		root.add(attr);
		const structNode = new FakeIndexNode('struct_item', 'struct Args {}', 6, 9);
		structNode.add(ident('Args', 6, 'type_identifier'), 'name');
		const fields = new FakeIndexNode('field_declaration_list', '', 6, 9);
		const f1 = new FakeIndexNode('field_declaration', 'paths: Vec<PathBuf>', 7);
		f1.add(ident('paths', 7), 'name');
		f1.add(new FakeIndexNode('type', 'Vec<PathBuf>', 7), 'type');
		const f2 = new FakeIndexNode('field_declaration', 'lines: bool', 8);
		f2.add(ident('lines', 8), 'name');
		f2.add(new FakeIndexNode('type', 'bool', 8), 'type');
		fields.add(f1);
		fields.add(f2);
		structNode.add(fields);
		root.add(structNode);

		const fn = new FakeIndexNode('function_item', 'fn count_words() {}', 11, 13);
		fn.add(ident('count_words', 11), 'name');
		fn.add(new FakeIndexNode('parameters', '(text: &str)', 11));
		fn.add(new FakeIndexNode('type', 'usize', 11), 'return_type');
		root.add(fn);

		const out = indexParsedTree(root, 'rust');
		assert.match(out, /imports: \[1-3\]/);
		assert.match(out, /clap::Parser/);
		assert.match(out, /std::fs/);
		assert.match(out, /#\[derive\(Parser\)\]/);
		assert.match(out, /struct Args \[6-9\]/);
		assert.match(out, /paths: Vec<PathBuf>/);
		assert.match(out, /count_words\(text: &str\) -> usize \[11-13\]/);
	});

	test('collapses rust tests into a tests range', () => {
		const root = new FakeIndexNode('source_file', '', 1, 10);
		root.add(new FakeIndexNode('attribute_item', '#[cfg(test)]', 4));
		const modNode = new FakeIndexNode('mod_item', 'mod tests {}', 5, 9);
		modNode.add(ident('tests', 5), 'name');
		root.add(modNode);
		const out = indexParsedTree(root, 'rust');
		assert.match(out, /tests: \[5\]/);
		assert.doesNotMatch(out, /mod:/);
	});
});
