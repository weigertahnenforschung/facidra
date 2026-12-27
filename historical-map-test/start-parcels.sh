#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
export FACIDRA_EXTENT=castle FACIDRA_RECONSTRUCTION=gemini FACIDRA_PLACE=kallmuenz
if [ "${1:-}" = "--place" ]; then export FACIDRA_PLACE="${2:?Ort fehlt}";shift 2;fi
case "$FACIDRA_PLACE" in kallmuenz|burglengenfeld|regensburg|hohenfels) ;; *) echo "Unbekannter Ort";exit 1;;esac
if [ ! -x .venv/bin/python ];then echo "Bitte zuerst start-reconstruction.sh ausführen.";exit 1;fi
if [ "${1:-}" = "--verify-boundaries" ]; then
  shift
  .venv/bin/python parcel_verify.py "$@"
elif [ "${1:-}" = "--missing-houses" ]; then
  shift
  .venv/bin/python refine-cadastre.py houses "$@"
elif [ "${1:-}" = "--parcel-tiles" ]; then
  shift
  .venv/bin/python refine-cadastre.py parcels "$@"
elif [ "${1:-}" = "--house-numbers" ]; then
  shift
  .venv/bin/python annotate-house-numbers.py "$@"
else
  .venv/bin/python annotate-parcels.py "$@"
fi
