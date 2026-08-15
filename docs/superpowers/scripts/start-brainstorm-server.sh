#!/usr/bin/env bash
# Start the Superpowers visual-companion server with mockups under
# docs/superpowers/brainstorm/ (not <repo>/.superpowers/brainstorm/).
#
# Usage: start-brainstorm-server.sh [--foreground] [--host <bind>] [--url-host <host>]
#
# Finds the plugin's server.cjs and runs it with BRAINSTORM_DIR pointed at this repo.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO="$(cd "$SCRIPT_DIR/../../.." && pwd)"
SCREEN_BASE="$REPO/docs/superpowers/brainstorm"

FOREGROUND="false"
BIND_HOST="127.0.0.1"
URL_HOST=""
while [[ $# -gt 0 ]]; do
	case "$1" in
		--project-dir)
			echo "start-brainstorm-server.sh: ignoring --project-dir (always uses $SCREEN_BASE)" >&2
			shift 2
			;;
		--host)
			BIND_HOST="$2"
			shift 2
			;;
		--url-host)
			URL_HOST="$2"
			shift 2
			;;
		--foreground|--no-daemon)
			FOREGROUND="true"
			shift
			;;
		--background|--daemon)
			FOREGROUND="false"
			shift
			;;
		-h|--help)
			sed -n '2,10p' "$0"
			exit 0
			;;
		*)
			echo "{\"error\": \"Unknown argument: $1\"}"
			exit 1
			;;
	esac
done

if [[ -z "$URL_HOST" ]]; then
	if [[ "$BIND_HOST" == "127.0.0.1" || "$BIND_HOST" == "localhost" ]]; then
		URL_HOST="localhost"
	else
		URL_HOST="$BIND_HOST"
	fi
fi

find_plugin_scripts() {
	local d
	for d in \
		"$HOME/.claude/plugins/cache/claude-plugins-official/superpowers/"*/skills/brainstorming/scripts \
		"$HOME/.cursor/plugins/cache/claude-plugins-official/superpowers/"*/skills/brainstorming/scripts
	do
		if [[ -f "$d/server.cjs" ]]; then
			echo "$d"
			return 0
		fi
	done
	return 1
}

PLUGIN_SCRIPTS="$(find_plugin_scripts | sort | tail -1 || true)"
if [[ -z "$PLUGIN_SCRIPTS" || ! -f "$PLUGIN_SCRIPTS/server.cjs" ]]; then
	echo '{"error": "Could not find Superpowers brainstorming server.cjs in the plugin cache"}' >&2
	exit 1
fi

SESSION_ID="$$-$(date +%s)"
SCREEN_DIR="$SCREEN_BASE/$SESSION_ID"
PID_FILE="$SCREEN_DIR/.server.pid"
LOG_FILE="$SCREEN_DIR/.server.log"
mkdir -p "$SCREEN_DIR"

if [[ -f "$PID_FILE" ]]; then
	old_pid=$(cat "$PID_FILE")
	kill "$old_pid" 2>/dev/null || true
	rm -f "$PID_FILE"
fi

OWNER_PID="$(ps -o ppid= -p "$PPID" 2>/dev/null | tr -d ' ')"
if [[ -z "$OWNER_PID" || "$OWNER_PID" == "1" ]]; then
	OWNER_PID="$PPID"
fi

cd "$PLUGIN_SCRIPTS"

if [[ "$FOREGROUND" == "true" ]]; then
	echo "$$" > "$PID_FILE"
	exec env BRAINSTORM_DIR="$SCREEN_DIR" BRAINSTORM_HOST="$BIND_HOST" BRAINSTORM_URL_HOST="$URL_HOST" BRAINSTORM_OWNER_PID="$OWNER_PID" node server.cjs
fi

nohup env BRAINSTORM_DIR="$SCREEN_DIR" BRAINSTORM_HOST="$BIND_HOST" BRAINSTORM_URL_HOST="$URL_HOST" BRAINSTORM_OWNER_PID="$OWNER_PID" node server.cjs > "$LOG_FILE" 2>&1 &
SERVER_PID=$!
disown "$SERVER_PID" 2>/dev/null || true
echo "$SERVER_PID" > "$PID_FILE"

for _ in {1..50}; do
	if grep -q "server-started" "$LOG_FILE" 2>/dev/null; then
		grep "server-started" "$LOG_FILE" | head -1
		exit 0
	fi
	sleep 0.1
done

echo '{"error": "Server failed to start within 5 seconds"}' >&2
exit 1
