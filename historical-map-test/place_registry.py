"""Stable per-place names, extents and cache paths shared by the local tools."""
import json,re
from pathlib import Path

ROOT=Path(__file__).resolve().parent
BASE=ROOT/".local"
REGISTRY=BASE/"places.json"
BUILTIN={
 "kallmuenz":("Kallmünz",11.955,49.1612,840),
 "burglengenfeld":("Burglengenfeld",12.0400,49.2065,1000),
 "regensburg":("Regensburg",12.097,49.020,1400),
 "hohenfels":("Hohenfels",11.84778,49.20361,840),
}

def places():
    data=dict(BUILTIN)
    if REGISTRY.exists():
        for slug,item in json.loads(REGISTRY.read_text()).items():
            if slug not in data and re.fullmatch(r"[a-z0-9-]+",slug) and len(item)==4:
                data[slug]=tuple(item)
    return data

def register(slug,item):
    if slug in places():return
    data=json.loads(REGISTRY.read_text()) if REGISTRY.exists() else {}
    data[slug]=list(item)
    BASE.mkdir(parents=True,exist_ok=True)
    tmp=REGISTRY.with_suffix(".tmp")
    tmp.write_text(json.dumps(data,ensure_ascii=False,indent=2))
    tmp.replace(REGISTRY)

def source_version(slug):
    return "phase1-3-castle-v3" if slug=="kallmuenz" else "phase1-3-centre-v2" if slug=="burglengenfeld" else "phase1-3-centre-v1"

def reconstruction_dir(slug,gemini=True):
    castle=slug=="kallmuenz"
    version=("reconstruction-castle-gemini-v1" if castle else "reconstruction-eraser-gemini-v1") if gemini else ("reconstruction-castle-v7" if castle else "reconstruction-eraser-v7")
    if slug=="burglengenfeld":version+="-centre-v2"
    return BASE/slug/version
