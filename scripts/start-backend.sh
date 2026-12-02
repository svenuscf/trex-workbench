#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
export TREX_GUI_ALLOW_LIVE_TRAFFIC="${TREX_GUI_ALLOW_LIVE_TRAFFIC:-0}"
export TREX_SDK="${TREX_SDK:-/opt/trex/current/automation/trex_control_plane/interactive}"
if [[ -n "${TREX_GUI_PYTHON:-}" ]]; then
  workbench_python="$TREX_GUI_PYTHON"
elif [[ -x .venv/bin/python ]]; then
  workbench_python=.venv/bin/python
elif [[ -x "$HOME/trex-workbench-venv/bin/python" ]]; then
  workbench_python="$HOME/trex-workbench-venv/bin/python"
else
  workbench_python=python3
fi
exec "$workbench_python" -m uvicorn backend.app:app --host 127.0.0.1 --port 8765
