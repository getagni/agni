#!/usr/bin/env bash
# Launch Code OSS (VS Code from sources) for Core Agent development and automation.
#
# Default behavior (no flags):
#   - Fresh throwaway profile (no keychain / Copilot auth required)
#   - Requires CUSTOM_LLM_URL + CUSTOM_LLM_TOKEN in the environment
#   - Disables Copilot extensions, injects chat.coreAgent.enabled
#   - Isolated --shared-data-dir and unique debug ports
#
# Legacy Copilot path: pass --copilot-seed to slim-copy from an authenticated profile
# (default seed: ~/.vscode-oss-dev). May trigger OS keychain lookups.
#
# Prints a single JSON line to stdout with ports + paths. Logs go to stderr.
#
# Usage:
#   launch.sh [--agents] [--copilot-seed]
#             [--source-user-data-dir <path>] [--repo <vscode-repo-root>]
#             [--clone-extensions] [--full] [-- <extra code.sh args>]
#
# Flags:
#   --copilot-seed      Slim-copy from an authenticated profile instead of a fresh profile.
#   --clone-extensions  Copy the source extensions/ into the new profile (~10s).
#   --full              Copy the entire seeded profile (only with --copilot-seed).

set -euo pipefail
umask 077

AGENTS=0
COPILOT_SEED=0
SOURCE_UDD="${CODE_OSS_DEV_AUTHED_USER_DATA_DIR:-$HOME/.vscode-oss-dev}"
REPO=""
EXTRA_ARGS=()
CLONE_EXTENSIONS=0
FULL=0

while [[ $# -gt 0 ]]; do
	case "$1" in
		--agents) AGENTS=1; shift ;;
		--copilot-seed) COPILOT_SEED=1; shift ;;
		--source-user-data-dir) SOURCE_UDD="$2"; shift 2 ;;
		--repo) REPO="$2"; shift 2 ;;
		--clone-extensions|--copy-extensions) CLONE_EXTENSIONS=1; shift ;;
		--full) FULL=1; shift ;;
		# Deprecated aliases — Core Agent is the default now.
		--core-agent|--fresh-profile) shift ;;
		--) shift; EXTRA_ARGS=("$@"); break ;;
		*) echo "Unknown arg: $1" >&2; exit 2 ;;
	esac
done

if [[ "$COPILOT_SEED" != "1" ]]; then
	if [[ -z "${CUSTOM_LLM_URL:-}" || -z "${CUSTOM_LLM_TOKEN:-}" ]]; then
		echo "[launch.sh] CUSTOM_LLM_URL and CUSTOM_LLM_TOKEN must be set in the environment." >&2
		echo "[launch.sh] Export them in your shell or source a gitignored .env.local — do NOT store them in the OS keychain." >&2
		echo "[launch.sh] For legacy Copilot auth, pass --copilot-seed instead." >&2
		exit 2
	fi
fi

if [[ -z "$REPO" ]]; then
	if [[ -x "$PWD/scripts/code.sh" ]]; then
		REPO="$PWD"
	else
		echo "Could not find a vscode checkout in $PWD. Pass --repo <path>." >&2
		exit 2
	fi
fi

if [[ "$COPILOT_SEED" == "1" && ! -d "$SOURCE_UDD" ]]; then
	echo "Source user-data-dir does not exist: $SOURCE_UDD" >&2
	echo "Pass --source-user-data-dir <path> or set CODE_OSS_DEV_AUTHED_USER_DATA_DIR." >&2
	exit 2
fi

if [[ "$FULL" == "1" && "$COPILOT_SEED" != "1" ]]; then
	echo "[launch.sh] --full requires --copilot-seed (nothing to copy in the default fresh profile)." >&2
	exit 2
fi

pick_port() {
	node -e '
		const net = require("net");
		const s = net.createServer();
		s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => console.log(p)); });
	'
}

CDP_PORT=$(pick_port)
EXTHOST_PORT=$(pick_port)
MAIN_PORT=$(pick_port)
AGENTHOST_PORT=$(pick_port)

STAMP=$(date +%Y%m%d-%H%M%S)-$$
# Keep paths short — macOS IPC socket paths must stay under ~103 chars (see main.js claimInstance).
RUN_DIR="/tmp/vsc-${STAMP}"
DEST_UDD="$RUN_DIR/user-data"
SHARED_DATA_DIR="$RUN_DIR/shared-data"
mkdir -p "$DEST_UDD" "$SHARED_DATA_DIR"

EXCLUDES=(
	'/extensions'
	'/workspaceStorage' 'User/workspaceStorage'
	'User/History'
	'/CachedExtensionVSIXs'
	'/logs'
	'/Cache' '/Code Cache' '/CachedData' '/component_crx_cache'
	'/GPUCache' '/ShaderCache' '/Dawn*Cache'
	'/Backups' '/blob_storage' '/BrowserMetrics' '/Crashpad'
	'/Session Storage'
	'/Singleton*'
	'*.lock' '*.sock'
)

if [[ "$COPILOT_SEED" == "1" ]]; then
	if [[ "$FULL" == "1" ]]; then
		echo "[launch.sh] full copy: $SOURCE_UDD -> $DEST_UDD" >&2
		rsync -a "$SOURCE_UDD/" "$DEST_UDD/"
	else
		echo "[launch.sh] copilot-seed slim copy: $SOURCE_UDD -> $DEST_UDD" >&2
		RSYNC_ARGS=(-a)
		for e in "${EXCLUDES[@]}"; do RSYNC_ARGS+=(--exclude="$e"); done
		rsync "${RSYNC_ARGS[@]}" "$SOURCE_UDD/" "$DEST_UDD/"
	fi
else
	echo "[launch.sh] fresh profile: $DEST_UDD" >&2
	mkdir -p "$DEST_UDD/User"
fi

EXT_DIR="$DEST_UDD/extensions"
mkdir -p "$EXT_DIR"
if [[ "$COPILOT_SEED" == "1" && "$FULL" != "1" && "$CLONE_EXTENSIONS" == "1" ]]; then
	echo "[launch.sh] copying extensions: $SOURCE_UDD/extensions -> $EXT_DIR" >&2
	rsync -a "$SOURCE_UDD/extensions/" "$EXT_DIR/"
fi

SETTINGS_FILE="$DEST_UDD/User/settings.json"
mkdir -p "$(dirname "$SETTINGS_FILE")"
if ! node - "$SETTINGS_FILE" "$COPILOT_SEED" <<'NODE'
const fs = require('fs');
const f = process.argv[2];
const copilotSeed = process.argv[3] === '1';

const KEYS = {
	'files.simpleDialog.enable': true,
};
if (!copilotSeed) {
	KEYS['chat.coreAgent.enabled'] = true;
}

let text;
try { text = fs.readFileSync(f, 'utf8'); }
catch (e) {
	if (e.code === 'ENOENT') text = '';
	else { console.error('[launch.sh] cannot read ' + f + ': ' + e.message); process.exit(1); }
}

function escapeRegExp(s) {
	return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function setKeyValue(existing, key, value) {
	const serialized = JSON.stringify(value);
	const keyValueRe = new RegExp('("' + escapeRegExp(key) + '"\\s*:\\s*)(true|false|null|"[^"\\n]*"|-?\\d+(?:\\.\\d+)?)', 'g');
	if (keyValueRe.test(existing)) {
		return existing.replace(keyValueRe, '$1' + serialized);
	}

	const lastBrace = existing.lastIndexOf('}');
	if (lastBrace === -1) {
		console.error('[launch.sh] settings.json has no closing brace — refusing to clobber it: ' + f);
		process.exit(1);
	}
	const firstBrace = existing.indexOf('{');
	if (firstBrace === -1 || firstBrace >= lastBrace) {
		console.error('[launch.sh] settings.json has no opening brace — refusing to clobber it: ' + f);
		process.exit(1);
	}
	const between = existing.slice(firstBrace + 1, lastBrace)
		.replace(/\/\*[\s\S]*?\*\//g, '')
		.replace(/\/\/[^\n]*/g, '')
		.trim();
	const insertion = between.length === 0
		? '\n  "' + key + '": ' + serialized + '\n'
		: ',\n  "' + key + '": ' + serialized + '\n';
	return existing.slice(0, lastBrace) + insertion + existing.slice(lastBrace);
}

if (text.trim() === '') {
	const obj = {};
	for (const [k, v] of Object.entries(KEYS)) {
		obj[k] = v;
	}
	fs.writeFileSync(f, JSON.stringify(obj, null, 2) + '\n');
	process.exit(0);
}

let updated = text;
for (const [key, value] of Object.entries(KEYS)) {
	updated = setKeyValue(updated, key, value);
}
fs.writeFileSync(f, updated);
NODE
then
	echo "[launch.sh] failed to ensure automation settings in $SETTINGS_FILE" >&2
	exit 1
fi
echo "[launch.sh] ensured automation settings in $SETTINGS_FILE" >&2

unset ELECTRON_RUN_AS_NODE

CODE_SH="$REPO/scripts/code.sh"
if [[ ! -x "$CODE_SH" ]]; then
	echo "Could not find an executable Code OSS launcher at $CODE_SH. Pass --repo <vscode-repo-root>." >&2
	exit 2
fi

ARGS=(
	"--user-data-dir=$DEST_UDD"
	"--extensions-dir=$EXT_DIR"
	"--shared-data-dir=$SHARED_DATA_DIR"
	"--remote-debugging-port=$CDP_PORT"
	"--inspect-extensions=$EXTHOST_PORT"
	"--inspect=$MAIN_PORT"
	"--inspect-agenthost=$AGENTHOST_PORT"
)
if [[ "$AGENTS" == "1" ]]; then
	ARGS=("--agents" "${ARGS[@]}")
fi
if [[ "$COPILOT_SEED" != "1" ]]; then
	# Core Agent automation must never touch the OS keychain:
	#   --use-inmemory-secretstorage  → skip Electron safeStorage / keychain probe (see test-integration.sh)
	#   disable auth + Copilot extensions → they read SecretStorage on activate (github-authentication logs "Reading sessions from keychain")
	ARGS+=(
		"--use-inmemory-secretstorage"
		"--disable-extension=vscode.github-authentication"
		"--disable-extension=vscode.microsoft-authentication"
		"--disable-extension=GitHub.copilot-chat"
		"--disable-extension=GitHub.copilot"
	)
fi
if (( ${#EXTRA_ARGS[@]} )); then
	ARGS+=("${EXTRA_ARGS[@]}")
fi

LOG_FILE="$RUN_DIR/code.log"
echo "[launch.sh] launching: $CODE_SH ${ARGS[*]}" >&2
echo "[launch.sh] logs: $LOG_FILE" >&2

echo "[launch.sh] running pre-launch (ensures electron + compiled output + built-ins)..." >&2
if ! ( cd "$REPO" && node build/lib/preLaunch.ts ) >>"$LOG_FILE" 2>&1; then
	echo "[launch.sh] pre-launch FAILED. Log tail:" >&2
	tail -n 80 "$LOG_FILE" >&2
	exit 1
fi

nohup env VSCODE_SKIP_PRELAUNCH=1 \
	CUSTOM_LLM_URL="${CUSTOM_LLM_URL:-}" \
	CUSTOM_LLM_TOKEN="${CUSTOM_LLM_TOKEN:-}" \
	CUSTOM_LLM_DEBUG="${CUSTOM_LLM_DEBUG:-}" \
	AGENTO11Y_ENDPOINT="${AGENTO11Y_ENDPOINT:-}" \
	AGENTO11Y_PROTOCOL="${AGENTO11Y_PROTOCOL:-}" \
	AGENTO11Y_AUTH_MODE="${AGENTO11Y_AUTH_MODE:-}" \
	AGENTO11Y_AUTH_TENANT_ID="${AGENTO11Y_AUTH_TENANT_ID:-}" \
	AGENTO11Y_AUTH_TOKEN="${AGENTO11Y_AUTH_TOKEN:-}" \
	OTEL_EXPORTER_OTLP_ENDPOINT="${OTEL_EXPORTER_OTLP_ENDPOINT:-}" \
	OTEL_EXPORTER_OTLP_HEADERS="${OTEL_EXPORTER_OTLP_HEADERS:-}" \
	"$CODE_SH" "${ARGS[@]}" \
	</dev/null >>"$LOG_FILE" 2>&1 &
PID=$!
disown $PID 2>/dev/null || true

echo "[launch.sh] waiting for CDP on port $CDP_PORT (timeout 90s)..." >&2
READY=0
for i in $(seq 1 90); do
	if ! kill -0 "$PID" 2>/dev/null; then
		echo "[launch.sh] code.sh (PID $PID) exited before CDP came up. Log tail:" >&2
		tail -n 80 "$LOG_FILE" >&2
		exit 1
	fi
	if curl -sf -o /dev/null --max-time 1 "http://127.0.0.1:$CDP_PORT/json/version" 2>/dev/null; then
		READY=1
		echo "[launch.sh] CDP ready after ${i}s" >&2
		break
	fi
	sleep 1
done
if [[ "$READY" != "1" ]]; then
	echo "[launch.sh] timed out waiting for CDP on port $CDP_PORT. Log tail:" >&2
	tail -n 80 "$LOG_FILE" >&2
	exit 1
fi

node -e '
	console.log(JSON.stringify({
		pid: '"$PID"',
		cdpPort: '"$CDP_PORT"',
		extHostPort: '"$EXTHOST_PORT"',
		mainPort: '"$MAIN_PORT"',
		agentHostPort: '"$AGENTHOST_PORT"',
		userDataDir: process.argv[1],
		extensionsDir: process.argv[2],
		sharedDataDir: process.argv[3],
		runDir: process.argv[4],
		logFile: process.argv[5],
		repo: process.argv[6],
		agents: '"$AGENTS"' === 1,
		copilotSeed: '"$COPILOT_SEED"' === 1,
	}));
' "$DEST_UDD" "$EXT_DIR" "$SHARED_DATA_DIR" "$RUN_DIR" "$LOG_FILE" "$REPO"
