#!/usr/bin/env bash
# After attach: dismiss login/onboarding blockers and open+focus Chat.
#
# Usage (after: npx @playwright/cli -s=$PW_SESSION attach --cdp=...):
#   export PW_SESSION=mysession
#   .claude/skills/launch/scripts/ready-workbench.sh
#   # optional: --agents  (skips Open Chat shortcut; Agents window chat is already primary)
#
# Prints one JSON line: {clicked, removedOverlay, chatVisible}

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="$(cd "$SCRIPT_DIR/../../../.." && pwd)"
AGENTS=0
SESSION="${PW_SESSION:-}"

while [[ $# -gt 0 ]]; do
	case "$1" in
		--session) SESSION="$2"; shift 2 ;;
		--agents) AGENTS=1; shift ;;
		-h|--help)
			sed -n '2,12p' "$0"
			exit 0
			;;
		*) echo "Unknown arg: $1" >&2; exit 2 ;;
	esac
done

if [[ -z "$SESSION" ]]; then
	echo "ready-workbench.sh: set PW_SESSION or pass --session NAME" >&2
	exit 2
fi

export TMPDIR="${TMPDIR:-/tmp}"
export PW_SESSION="$SESSION"
cd "$REPO"

# Dismiss blockers (login / onboarding overlay)
npx @playwright/cli -s="$SESSION" eval '(() => {
	const clicked = [];
	const labels = ["Continue without Signing In","Continue without signing in","Don\x27t show again","Skip for now","Skip","Mark Done","Got it","Continue"];
	for (const label of labels) {
		for (const el of document.querySelectorAll("button, .monaco-button, a.monaco-button")) {
			const text = (el.textContent || "").replace(/\s+/g, " ").trim();
			if (text === label || text.includes(label)) { el.click(); clicked.push(text); break; }
		}
	}
	const overlay = document.querySelector(".onboarding-a-overlay");
	if (overlay) overlay.remove();
	return { clicked, removedOverlay: !!overlay };
})()' >/dev/null

if [[ "$AGENTS" != "1" ]]; then
	# Open chat only if input not already visible (⌃⌘I toggles — do not press blindly)
	VISIBLE=$(npx @playwright/cli -s="$SESSION" eval '(() => {
		const sels = [".part.auxiliarybar .native-edit-context",".interactive-input-editor .native-edit-context",".native-edit-context"];
		for (const sel of sels) {
			const el = document.querySelector(sel);
			if (!(el instanceof HTMLElement)) continue;
			const r = el.getBoundingClientRect();
			if (r.width > 0 && r.height > 0) return true;
		}
		return false;
	})()' | sed -n '/### Result/,/### Ran/p' | sed '1d;$d' | tr -d '\n' | tr -d ' ')
	if [[ "$VISIBLE" != "true" ]]; then
		if [[ "$(uname -s)" == "Darwin" ]]; then
			npx @playwright/cli -s="$SESSION" press Control+Meta+i >/dev/null
		else
			npx @playwright/cli -s="$SESSION" press Control+Alt+i >/dev/null
		fi
		sleep 1
		# dismiss again in case a dialog appeared when chat opened
		npx @playwright/cli -s="$SESSION" eval '(() => {
			for (const t of ["Continue without Signing In","Skip","Continue","Got it"]) {
				for (const el of document.querySelectorAll("button,.monaco-button")) {
					if ((el.textContent||"").includes(t)) { el.click(); break; }
				}
			}
			document.querySelector(".onboarding-a-overlay")?.remove();
			return true;
		})()' >/dev/null
	fi
fi

# Focus input via click (avoids toggle)
npx @playwright/cli -s="$SESSION" eval '(() => {
	const sels = [".part.auxiliarybar .new-chat-input-area .native-edit-context",".part.auxiliarybar .native-edit-context",".interactive-input-editor .native-edit-context",".native-edit-context"];
	for (const sel of sels) {
		const el = document.querySelector(sel);
		if (el instanceof HTMLElement) {
			const r = el.getBoundingClientRect();
			if (r.width > 0 && r.height > 0) { el.focus(); el.click(); return { focused: sel }; }
		}
	}
	return { focused: null };
})()' >/dev/null

npx @playwright/cli -s="$SESSION" eval '(() => {
	const sels = [".part.auxiliarybar .native-edit-context",".interactive-input-editor .native-edit-context",".native-edit-context"];
	let chatVisible = false;
	for (const sel of sels) {
		const el = document.querySelector(sel);
		if (!(el instanceof HTMLElement)) continue;
		const r = el.getBoundingClientRect();
		if (r.width > 0 && r.height > 0) { chatVisible = true; break; }
	}
	return {
		chatVisible,
		hasOnboardingOverlay: !!document.querySelector(".onboarding-a-overlay.visible"),
		activeIsEditContext: document.activeElement?.classList?.contains("native-edit-context") ?? false,
	};
})()'
