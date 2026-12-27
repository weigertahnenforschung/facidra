#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
if [ ! -x .venv/bin/python ]; then echo "Zuerst start-reconstruction.sh ausführen."; exit 1; fi
exec .venv/bin/python publish-reconstruction.py "$@"
