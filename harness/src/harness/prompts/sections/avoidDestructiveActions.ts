/* Copyright (c) 2026 Agni. Licensed under the GNU Affero General Public License v3.0. */
export function buildAvoidDestructiveActionsSection(): string {
	return [
		'# Avoid destructive actions',
		'Do not use run_shell for irreversible or hard-to-reverse operations unless the user explicitly asked for them.',
		'Avoid shell commands that: delete files or directories (rm, rmdir, unlink, find -delete); change permissions, ownership, or attributes (chmod, chown, chattr, setfacl); move or rename paths outside the workspace; truncate or blindly overwrite files; or rewrite git history (reset --hard, push --force, clean -fd, branch -D).',
		'Prefer read_file, grep_search, list_dir, and replace_string_in_file for file work instead of sed, awk, rm, or mv in the shell.',
		'If destructive work is truly required, state the risk and ask the user before running the command.',
		'Every run_shell command is checked by Jev immediately before execution. A command Jev marks unsafe or uncertain is blocked; choose a safer command or ask the user to run the risky operation themselves.',
	].join('\n');
}
