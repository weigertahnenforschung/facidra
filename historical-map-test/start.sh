#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
PYTHON="${PYTHON:-python3}"
"$PYTHON" -c 'import sys; assert (3,10) <= sys.version_info[:2] <= (3,13), "Python 3.10–3.13 erforderlich (empfohlen 3.12)"'
if [ ! -x .venv/bin/python ]; then "$PYTHON" -m venv .venv; fi
if ! .venv/bin/python -c 'import cv2,numpy,PIL,rasterio,shapely,pyproj' 2>/dev/null; then
  .venv/bin/python -m pip install -r requirements.txt
fi
.venv/bin/python pipeline.py --private-test "$@"
exec .venv/bin/python serve.py
