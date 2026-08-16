import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { formatWorkspaceAgentsMdSection } from '../../../common/harness/coreAgentAgentsMd.js';

suite('CoreAgent AGENTS.md', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('format returns undefined when there are no entries', () => {
		assert.strictEqual(formatWorkspaceAgentsMdSection([]), undefined);
	});

	test('format labels each folder and uses the spec heading', () => {
		const section = formatWorkspaceAgentsMdSection([
			{ folderName: 'vscode', content: 'Use the launch skill.' },
			{ folderName: 'docs', content: 'Keep specs in docs/superpowers.' },
		]);
		assert.ok(section);
		assert.match(section, /^# Workspace agent instructions \(AGENTS\.md\)/);
		assert.match(section, /## vscode\nUse the launch skill\./);
		assert.match(section, /## docs\nKeep specs in docs\/superpowers\./);
	});
});
