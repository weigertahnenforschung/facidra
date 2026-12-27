#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
export FACIDRA_EXTENT=castle
export FACIDRA_RECONSTRUCTION=gemini
export FACIDRA_PLACE="${FACIDRA_PLACE:-}"
args=()
while [ "$#" -gt 0 ]; do
  case "$1" in
    --local) export FACIDRA_RECONSTRUCTION=local; shift ;;
    --place) export FACIDRA_PLACE="${2:?Ort fehlt}"; shift 2 ;;
    *) args+=("$1"); shift ;;
  esac
done
if [ -z "$FACIDRA_PLACE" ]; then
  printf '%s\n' "Ort auswählen:" "1) Kallmünz (Standard)" "2) Burglengenfeld" "3) Regensburg (Altstadt)" "4) Hohenfels"
  read -r -p "Auswahl [1–4]: " choice
  case "$choice" in ""|1) FACIDRA_PLACE=kallmuenz;; 2) FACIDRA_PLACE=burglengenfeld;; 3) FACIDRA_PLACE=regensburg;; 4) FACIDRA_PLACE=hohenfels;; *) echo "Ungültige Auswahl"; exit 1;; esac
fi
case "$FACIDRA_PLACE" in kallmuenz|burglengenfeld|regensburg|hohenfels) ;; *) echo "Unbekannter Ort: $FACIDRA_PLACE"; exit 1;; esac
export FACIDRA_PLACE

PYTHON="${PYTHON:-python3}"
if [ ! -x .venv/bin/python ]; then
  if command -v python3.12 >/dev/null 2>&1; then PYTHON=python3.12
  elif command -v brew >/dev/null 2>&1 && [ -x "$(brew --prefix python@3.12)/bin/python3.12" ]; then PYTHON="$(brew --prefix python@3.12)/bin/python3.12"; fi
  "$PYTHON" -c 'import sys; assert (3,11) <= sys.version_info[:2] <= (3,13), "Python 3.11–3.13 erforderlich (empfohlen 3.12)"'
  "$PYTHON" -m venv .venv
fi
PY=.venv/bin/python
if ! "$PY" -c 'import cv2,numpy,PIL,rasterio,shapely,pyproj' 2>/dev/null; then "$PY" -m pip install -r requirements.txt; fi
if [ "$FACIDRA_RECONSTRUCTION" = "local" ]; then
# Qwen runs in its own virtual environment; the previous MFLUX installation is untouched.
if [ ! -x .venv-vlm/bin/python ]; then "$PY" -m venv .venv-vlm; fi
export FACIDRA_VLM_PYTHON="$PWD/.venv-vlm/bin/python"
if ! "$FACIDRA_VLM_PYTHON" -c 'from importlib.metadata import version; assert tuple(map(int,version("mlx-vlm").split(".")[:3])) >= (0,8,6)' 2>/dev/null; then
  "$FACIDRA_VLM_PYTHON" -m pip install --upgrade 'mlx-vlm==0.8.6'
fi
else
  OUT="$("$PY" -c 'from reconstruction import OUT; print(OUT)')"
  if [ ! -f "$OUT/gemini-raw.png" ] && [ ! -f "$OUT/manifest.json" ]; then
    echo "Eine kostenpflichtige Nano-Banana-Anfrage (2K), nur der historische Plan. Kein automatischer Neuversuch."
    read -r -p "Fortfahren? [j/N] " answer
    case "$answer" in j|J|y|Y) ;; *) exit 0;; esac
    if [ -z "${GEMINI_API_KEY:-${GOOGLE_API_KEY:-}}" ]; then
      read -r -s -p "Gemini API-Key: " GEMINI_API_KEY; echo
      export GEMINI_API_KEY
    fi
  fi
fi
"$PY" pipeline.py --private-test
ai_pid=""
cleanup(){ if [ -n "$ai_pid" ]; then kill "$ai_pid" 2>/dev/null || true; fi; }
trap cleanup EXIT
"$PY" reconstruction.py ${args[@]+"${args[@]}"} &
ai_pid=$!
"$PY" serve-reconstruction.py
