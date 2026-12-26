#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
export FACIDRA_EXTENT=castle
PYTHON="${PYTHON:-python3}"
if [ ! -x .venv/bin/python ]; then
  if command -v python3.12 >/dev/null 2>&1; then PYTHON=python3.12
  elif command -v brew >/dev/null 2>&1 && [ -x "$(brew --prefix python@3.12)/bin/python3.12" ]; then PYTHON="$(brew --prefix python@3.12)/bin/python3.12"; fi
  "$PYTHON" -c 'import sys; assert (3,11) <= sys.version_info[:2] <= (3,13), "Python 3.11–3.13 erforderlich (empfohlen 3.12)"'
  "$PYTHON" -m venv .venv
fi
PY=.venv/bin/python
if ! "$PY" -c 'import cv2,numpy,PIL,rasterio,shapely,pyproj' 2>/dev/null; then "$PY" -m pip install -r requirements.txt; fi
# Cache from your successful first version remains valid and is reused.
"$PY" pipeline.py --private-test
"$PY" reconstruction.py --geometry-only "$@"
ai_pid=""
cleanup(){ if [ -n "$ai_pid" ]; then kill "$ai_pid" 2>/dev/null || true; fi; }
trap cleanup EXIT
if [[ " $* " != *" --geometry-only "* ]]; then
  (
    # Same MFLUX version and architecture as the successful v2 local test.
    if ! "$PY" -c 'import importlib.metadata as m; assert m.version("mflux")=="0.25.0"' 2>/dev/null; then
      echo "Installiere MFLUX 0.25.0 (einmalig) …"
      if ! "$PY" -m pip install 'mflux==0.25.0'; then
        "$PY" -c 'import json,pathlib;p=pathlib.Path(".local/kallmuenz/reconstruction-castle-v5/manifest.json");d=json.loads(p.read_text());d.update(status="ai_error",error="MFLUX-Installation fehlgeschlagen; Terminal prüfen");p.write_text(json.dumps(d))'; exit 1
      fi
    fi
    exec "$PY" reconstruction.py
  ) &
  ai_pid=$!
fi
"$PY" serve-reconstruction.py
