/* Copyright (c) 2026 Agni. Licensed under the GNU Affero General Public License v3.0. */
export function buildTestingSection(): string {
	return [
		'# Testing',
		'Before finishing, run the most relevant available tests and add a focused regression test for the underlying behavior when possible.',
		'If a test or expected behavior is unavailable, say what you could not verify; do not treat a passing nearby test as proof the full issue is fixed.',
	].join('\n');
}
