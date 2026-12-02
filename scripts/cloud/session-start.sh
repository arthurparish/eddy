#!/bin/bash
# SessionStart hook. Does nothing outside Claude cloud sessions. Safe to run again on resume.
[ "$CLAUDE_CODE_REMOTE" = "true" ] || exit 0
set -eo pipefail
# onnxruntime-node downloads its GPU binaries from a host the cloud network does not allow.
export ONNXRUNTIME_NODE_INSTALL_CUDA=skip ONNXRUNTIME_NODE_INSTALL=skip
cd "${CLAUDE_PROJECT_DIR:-$(dirname "$0")/../..}"
mkdir -p .cache/cloud
port="${EDDY_PORT:-4174}"; origin="http://127.0.0.1:$port"; log=.cache/cloud/start.log
ready() { curl --noproxy '*' -fsS -o /dev/null "$origin/api/me" 2>/dev/null; }
fail() { echo "Eddy could not $1. Last lines of $2:"; tail -n 25 "$2"; exit 0; }

if ready; then echo "Eddy is already running at $origin."; exit 0; fi

lock="$(sha256sum package-lock.json | cut -d' ' -f1)"
if [ "$(cat node_modules/.eddy-lock 2>/dev/null)" != "$lock" ]; then
  npm ci --no-audit --no-fund >"$log" 2>&1 || fail "install its dependencies" "$log"
  echo "$lock" > node_modules/.eddy-lock
fi
source_id="$(git rev-parse HEAD)-$( { git diff --binary HEAD; git ls-files --others --exclude-standard -z | xargs -0 -r sha256sum; } | sha256sum | cut -d' ' -f1)"
if [ ! -f dist/server/index.js ] || [ "$(cat .cache/cloud/built 2>/dev/null)" != "$source_id" ]; then
  npm run sites:build >"$log" 2>&1 || fail "build" "$log"
  echo "$source_id" > .cache/cloud/built
fi

# First start in this VM: the store does not exist yet, so seed it from committed projects.
seed=no; [ -d "${EDDY_DATA_DIRECTORY:-runtime-data}/d1" ] || seed=yes
setsid nohup node scripts/standalone.mjs > .cache/cloud/server.log 2>&1 < /dev/null &
for _ in $(seq 1 60); do ready && break; sleep 1; done
ready || fail "start" .cache/cloud/server.log
if [ "$seed" = yes ] && compgen -G "projects/*.eddy.json" >/dev/null; then npm run -s eddy -- import projects 2>&1 || echo "Some projects were not imported."; fi

echo "Eddy is running at $origin (log: .cache/cloud/server.log). Eddy MCP tools: if they are not loaded, use 'npm run eddy -- tools' and 'npm run eddy -- call <tool> <json>'."
echo "This VM is temporary. Before finishing project work run 'npm run eddy -- export projects' and commit the result."
