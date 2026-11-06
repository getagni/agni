/* Copyright (c) 2026 Agni. Licensed under the GNU Affero General Public License v3.0. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CancellationTokenSource, Resource, parseFrontMatter } from '../../src/contracts.js';
import { parseQuestions } from '../../src/questions.js';

test('cancellation notifies once and respects disposed subscriptions', async () => {
	const source = new CancellationTokenSource();
	const calls: string[] = [];
	const removed = source.token.onCancellationRequested(() => calls.push('removed'));
	removed.dispose();
	source.token.onCancellationRequested(() => calls.push('active'));
	source.cancel(); source.cancel();
	source.token.onCancellationRequested(() => calls.push('late'));
	await Promise.resolve();
	assert.deepEqual({ cancelled: source.token.isCancellationRequested, calls }, { cancelled: true, calls: ['active', 'late'] });
	source.dispose();
});

test('file resources preserve spaces, percent signs, and unicode', () => {
	const path = '/tmp/space % project/文件.ts';
	assert.equal(Resource.parse(Resource.file(path).toString()).fsPath, path);
});

test('skill front matter supports folded descriptions and malformed input', () => {
	const parsed = parseFrontMatter('---\nname: sample\ndescription: >-\n  Read a file\n  and explain it.\n---\nBody');
	assert.deepEqual([parsed?.getStringValue('name'), parsed?.getStringValue('description'), parseFrontMatter('---\nname: [\n---')], ['sample', 'Read a file and explain it.', undefined]);
});

test('questions accept legacy options and preserve multiple-choice behavior', () => {
	assert.deepEqual(parseQuestions([{ question: 'Which files?', options: [{ label: 'A' }, { label: 'B' }], multiSelect: true, allowFreeformInput: false }]), [{ question: 'Which files?', choices: [{ label: 'A', description: undefined }, { label: 'B', description: undefined }], multiSelect: true, allowFreeformInput: false }]);
	assert.throws(() => parseQuestions([{ question: '' }]), /question text/);
});
