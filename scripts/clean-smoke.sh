#!/bin/bash
set -euo pipefail
APP="${1:-desktop/build/Clef.app}"
NODE="$(command -v node)"
SMOKE_HOME="$(mktemp -d "${TMPDIR:-/tmp}/clef-clean-smoke.XXXXXX")"
PORT="$("$NODE" --input-type=module -e 'import net from "node:net"; const s=net.createServer(); s.listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close();});')"
env -i HOME="$SMOKE_HOME" PATH=/usr/bin:/bin:/usr/sbin:/sbin CLEF_HOME="$SMOKE_HOME/.clef" CLEF_UPDATER_DISABLED=1 AGENT_BRIDGE_PORT="$PORT" \
  "$NODE" "$APP/Contents/Resources/clef/monitor/server.mjs" >"$SMOKE_HOME/server.log" 2>&1 &
SMOKE_PID=$!
trap 'kill "$SMOKE_PID" 2>/dev/null || true' EXIT
for i in {1..100}; do
  if /usr/bin/curl -fsS "http://127.0.0.1:$PORT/api/health" >/dev/null 2>&1; then break; fi
  if ! kill -0 "$SMOKE_PID" 2>/dev/null; then cat "$SMOKE_HOME/server.log"; exit 1; fi
  sleep 0.1
done
for route in / /api/providers /api/sessions; do
  /usr/bin/curl --max-time 15 -fsS "http://127.0.0.1:$PORT$route" >"$SMOKE_HOME/response"
done
echo "PASS standalone: empty HOME, minimal PATH; / /api/providers /api/sessions ($SMOKE_HOME)"
