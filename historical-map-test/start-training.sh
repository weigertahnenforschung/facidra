#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
if [[ ! -x .venv-trainer/bin/python ]]; then
  PYTHON=""
  for candidate in /opt/homebrew/opt/python@3.12/bin/python3.12 /usr/local/opt/python@3.12/bin/python3.12 python3.12 .venv/bin/python; do
    if "$candidate" -c 'import sys; assert (3,10) <= sys.version_info[:2] <= (3,13)' >/dev/null 2>&1; then PYTHON="$candidate"; break; fi
  done
  if [[ -z "$PYTHON" ]]; then echo "Python 3.12 benötigt: brew install python@3.12"; exit 1; fi
  "$PYTHON" -m venv .venv-trainer
fi
if [[ ! -f .venv-trainer/.facidra-trainer-v1 ]]; then
  .venv-trainer/bin/python -m pip install 'torch>=2.6,<3' 'torchvision>=0.21,<1' 'google-genai>=1.50,<3' 'numpy>=1.26,<3' 'pillow>=10' 'pydantic>=2,<3'
  touch .venv-trainer/.facidra-trainer-v1
fi
if [[ "${1:-}" == "--sam" && ! -f .venv-trainer/.facidra-sam-v1 ]]; then
  .venv-trainer/bin/python -m pip install 'transformers>=5.0,<6' 'accelerate>=1.0' 'safetensors>=0.5'
  touch .venv-trainer/.facidra-sam-v1
fi
if [[ ! -f .venv-trainer/.facidra-nano-v1 ]]; then
  .venv-trainer/bin/python -m pip install 'pypdfium2>=4.30,<6'
  touch .venv-trainer/.facidra-nano-v1
fi
if [[ ! -f .venv-trainer/.facidra-sam31-parser-v1 ]]; then
  .venv-trainer/bin/python -m pip install meta-sam-parser
  touch .venv-trainer/.facidra-sam31-parser-v1
fi
if [[ ! -f .venv-trainer/.facidra-segformer-v1 ]]; then
  .venv-trainer/bin/python -m pip install 'transformers>=4.48,<6' 'safetensors>=0.5'
  touch .venv-trainer/.facidra-segformer-v1
fi
export HF_HOME="$PWD/.local/segmentation-training/hf-cache"
export TORCH_HOME="$PWD/.local/segmentation-training/torch-cache"
export PYTORCH_ENABLE_MPS_FALLBACK=1
exec .venv-trainer/bin/python trainer/server.py

