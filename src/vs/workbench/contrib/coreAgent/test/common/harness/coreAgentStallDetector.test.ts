import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { CoreAgentStallDetector } from '../../../common/harness/coreAgentStallDetector.js';

suite('CoreAgent stall detector', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	function read(path: string, preview = 'data') {
		return {
			toolName: 'read_file',
			parameters: { filePath: path },
			resultPreview: preview,
			isError: false,
			novelHash: true,
			mutating: false,
			verification: false,
			isReadSearch: true,
			isAskQuestions: false,
		};
	}

	test('three consecutive same-success reads return think, then ask', () => {
		const detector = new CoreAgentStallDetector({ enableThrash: false });
		assert.strictEqual(detector.record({ ...read('a.ts'), novelHash: true }), 'none');
		assert.strictEqual(detector.record({ ...read('a.ts'), novelHash: false }), 'none');
		assert.strictEqual(detector.record({ ...read('a.ts'), novelHash: false }), 'think');
		detector.noteThinkSent();
		assert.strictEqual(detector.record({ ...read('a.ts'), novelHash: false }), 'ask');
	});

	test('unique hashes do not duplicate-stall', () => {
		const detector = new CoreAgentStallDetector({ enableThrash: false });
		assert.strictEqual(detector.record(read('a.ts')), 'none');
		assert.strictEqual(detector.record(read('b.ts')), 'none');
		assert.strictEqual(detector.record(read('c.ts')), 'none');
		assert.strictEqual(detector.record(read('d.ts')), 'none');
	});

	test('same-success is consecutive not lifetime', () => {
		const detector = new CoreAgentStallDetector({ enableThrash: false });
		assert.strictEqual(detector.record({ ...read('a.ts'), novelHash: true }), 'none');
		assert.strictEqual(detector.record({ ...read('a.ts'), novelHash: false }), 'none');
		detector.resetEpisode();
		assert.strictEqual(detector.record({ ...read('a.ts'), novelHash: true }), 'none');
		assert.strictEqual(detector.record({ ...read('a.ts'), novelHash: false }), 'none');
		assert.strictEqual(detector.record({ ...read('a.ts'), novelHash: false }), 'think');
	});

	test('mutation resets the episode including think consumed', () => {
		const detector = new CoreAgentStallDetector({ enableThrash: false });
		detector.record({ ...read('a.ts'), novelHash: true });
		detector.record({ ...read('a.ts'), novelHash: false });
		assert.strictEqual(detector.record({ ...read('a.ts'), novelHash: false }), 'think');
		detector.noteThinkSent();
		assert.strictEqual(detector.record({
			toolName: 'replace_string_in_file',
			parameters: { filePath: 'a.ts' },
			resultPreview: 'updated',
			isError: false,
			novelHash: true,
			mutating: true,
			verification: false,
			isReadSearch: false,
			isAskQuestions: false,
		}), 'none');
		assert.strictEqual(detector.record({ ...read('a.ts'), novelHash: true }), 'none');
		assert.strictEqual(detector.record({ ...read('a.ts'), novelHash: false }), 'none');
	});

	test('twelve unique reads with thrash enabled return think', () => {
		const detector = new CoreAgentStallDetector({ enableThrash: true, thrashLimit: 12 });
		let action: string = 'none';
		for (let i = 0; i < 12; i++) {
			action = detector.record(read(`f${i}.ts`));
		}
		assert.strictEqual(action, 'think');
	});

	test('thrash stays off when disabled', () => {
		const detector = new CoreAgentStallDetector({ enableThrash: false, thrashLimit: 3 });
		assert.strictEqual(detector.record(read('a.ts')), 'none');
		assert.strictEqual(detector.record(read('b.ts')), 'none');
		assert.strictEqual(detector.record(read('c.ts')), 'none');
	});

	test('alternating A/B loop returns think', () => {
		const detector = new CoreAgentStallDetector({ enableThrash: false });
		const a = { ...read('a.ts'), novelHash: true };
		const b = { ...read('b.ts'), novelHash: true };
		assert.strictEqual(detector.record(a), 'none');
		assert.strictEqual(detector.record(b), 'none');
		assert.strictEqual(detector.record({ ...a, novelHash: false }), 'none');
		assert.strictEqual(detector.record({ ...b, novelHash: false }), 'think');
	});
});
