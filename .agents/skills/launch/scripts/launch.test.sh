#!/usr/bin/env bash
# Fast regression tests for launch.sh (no real LLM credentials required).
#
# Run: bash .agents/skills/launch/scripts/launch.test.sh
# Integration launch (spawns Code OSS): LAUNCH_SKILL_INTEGRATION=1 bash .../launch.test.sh

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
LAUNCH="$SCRIPT_DIR/launch.sh"
REPO="$(cd "$SCRIPT_DIR/../../../.." && pwd)"
PASS=0
FAIL=0

pass() { echo "  OK: $1"; PASS=$((PASS + 1)); }
fail() { echo "  FAIL: $1" >&2; FAIL=$((FAIL + 1)); }

assert_exit() {
	local expected=$1
	shift
	local label=$1
	shift
	set +e
	"$@" >/dev/null 2>&1
	local actual=$?
	set -e
	if [[ "$actual" -eq "$expected" ]]; then
		pass "$label (exit $actual)"
	else
		fail "$label (expected exit $expected, got $actual)"
	fi
}

echo "[launch.test] repo=$REPO"
echo "[launch.test] fast checks..."

# Default path requires CUSTOM_LLM_* (no --copilot-seed).
assert_exit 2 "$LAUNCH --repo $REPO" env -i HOME="$HOME" PATH="$PATH" TMPDIR="${TMPDIR:-/tmp}" "$LAUNCH" --repo "$REPO"

# --full without --copilot-seed is rejected.
assert_exit 2 "$LAUNCH --full" \
	env CUSTOM_LLM_URL=http://example/v1 CUSTOM_LLM_TOKEN=x "$LAUNCH" --repo "$REPO" --full

# --copilot-seed with missing source dir fails.
assert_exit 2 "$LAUNCH --copilot-seed missing seed" \
	"$LAUNCH" --repo "$REPO" --copilot-seed --source-user-data-dir /tmp/does-not-exist-launch-seed-$$

# Deprecated flags are accepted (silent no-ops) but still require env on default path.
assert_exit 2 "$LAUNCH --core-agent deprecated alias" \
	env -i HOME="$HOME" PATH="$PATH" TMPDIR="${TMPDIR:-/tmp}" "$LAUNCH" --repo "$REPO" --core-agent

# Settings injection: simulate the merge block on a temp file.
SETTINGS="$(mktemp)"
trap 'rm -f "$SETTINGS"' EXIT
node - "$SETTINGS" <<'NODE'
const fs = require('fs');
const f = process.argv[2];
const copilotSeed = '0';
const KEYS = { 'files.simpleDialog.enable': true, 'chat.coreAgent.enabled': true };
fs.writeFileSync(f, '{}\n');
// inline the same merge logic shape launch.sh uses
const text = fs.readFileSync(f, 'utf8');
const obj = JSON.parse(text.trim() || '{}');
for (const [k, v] of Object.entries(KEYS)) obj[k] = v;
fs.writeFileSync(f, JSON.stringify(obj, null, 2) + '\n');
const parsed = JSON.parse(fs.readFileSync(f, 'utf8'));
if (parsed['files.simpleDialog.enable'] !== true) process.exit(1);
if (parsed['chat.coreAgent.enabled'] !== true) process.exit(1);
NODE
if [[ $? -eq 0 ]]; then pass "settings injection shape"; else fail "settings injection shape"; fi

if [[ "${LAUNCH_SKILL_INTEGRATION:-}" == "1" ]]; then
	echo "[launch.test] integration: launching Code OSS (dummy CUSTOM_LLM_*, CDP only)..."
	set +e
	JSON=$(env \
		CUSTOM_LLM_URL='http://127.0.0.1:9/v1/chat/completions' \
		CUSTOM_LLM_TOKEN='launch-test-dummy' \
		"$LAUNCH" --repo "$REPO" -- \
		--disable-workspace-trust --skip-welcome --skip-release-notes \
		"$REPO" 2>&1 | tail -n1)
	RC=$?
	set -e
	if [[ "$RC" -eq 0 && "$JSON" == *'"cdpPort"'* && "$JSON" == *'"pid"'* ]]; then
		pass "integration launch returned CDP JSON"
		PID=$(node -e "const j=JSON.parse(process.argv[1]); console.log(j.pid)" "$JSON")
		kill "$PID" 2>/dev/null || true
		RUN_DIR=$(node -e "const j=JSON.parse(process.argv[1]); console.log(j.runDir)" "$JSON")
		rm -rf "$RUN_DIR" 2>/dev/null || true
	else
		fail "integration launch (exit $RC, json=${JSON:-empty})"
	fi
else
	echo "[launch.test] skip integration launch (set LAUNCH_SKILL_INTEGRATION=1 to enable)"
fi

echo "[launch.test] $PASS passed, $FAIL failed"
[[ "$FAIL" -eq 0 ]]
