/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

export function buildAvoidDestructiveActionsSection(): string {
	return [
		'# Avoid destructive actions',
		'Do not use run_shell for irreversible or hard-to-reverse operations unless the user explicitly asked for them.',
		'Avoid shell commands that: delete files or directories (rm, rmdir, unlink, find -delete); change permissions, ownership, or attributes (chmod, chown, chattr, setfacl); move or rename paths outside the workspace; truncate or blindly overwrite files; or rewrite git history (reset --hard, push --force, clean -fd, branch -D).',
		'Prefer read_file, grep_search, list_dir, and replace_string_in_file for file work instead of sed, awk, rm, or mv in the shell.',
		'If destructive work is truly required, state the risk and ask the user before running the command.',
		'Until automated command safety checks exist, treat every run_shell call as high risk and choose the safest alternative.',
	].join('\n');
}
