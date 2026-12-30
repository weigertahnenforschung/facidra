"""Stable per-place names, extents and cache paths shared by the local tools."""
import json,re,hashlib
from pathlib import Path

ROOT=Path(__file__).resolve().parent
BASE=ROOT/".local"
REGISTRY=BASE/"places.json"
EXTENTS=BASE/"place-extents.json"
REGIONS=BASE/"place-regions.json"
NUMBER_OPTIONS=BASE/"place-number-options.json"
DISPLAY_NAMES=BASE/"place-display-names.json"
BUILTIN={
 "kallmuenz":("Kallmünz",11.955,49.1612,840),
 "burglengenfeld":("Burglengenfeld",12.0400,49.2065,1000),
 "regensburg":("Regensburg",12.097,49.020,1400),
 "hohenfels":("Hohenfels",11.84778,49.20361,840),
}

def places(display_names=True):
    data=dict(BUILTIN)
    if REGISTRY.exists():
        for slug,item in json.loads(REGISTRY.read_text()).items():
            if slug not in data and re.fullmatch(r"[a-z0-9-]+",slug) and len(item)==4:
                data[slug]=tuple(item)
    if EXTENTS.exists():
        for slug,item in json.loads(EXTENTS.read_text()).items():
            if slug in data and len(item)==4:data[slug]=tuple(item)
    if display_names and DISPLAY_NAMES.exists():
        for slug,name in json.loads(DISPLAY_NAMES.read_text()).items():
            if slug in data and isinstance(name,str) and name.strip():data[slug]=(name,*data[slug][1:])
    return data

def validate_display_name(name):
    if not isinstance(name,str):raise ValueError("Bitte einen Ortsnamen eingeben.")
    name=" ".join(name.split())
    if not 1<=len(name)<=120 or any(ord(c)<32 for c in name):raise ValueError("Ortsname muss 1 bis 120 Zeichen lang sein.")
    return name

def rename_place(slug,name):
    if slug not in places(False):raise ValueError("Unbekannter Ort.")
    name=validate_display_name(name)
    data=json.loads(DISPLAY_NAMES.read_text()) if DISPLAY_NAMES.exists() else {}
    data[slug]=name
    BASE.mkdir(parents=True,exist_ok=True)
    tmp=DISPLAY_NAMES.with_suffix(".tmp")
    tmp.write_text(json.dumps(data,ensure_ascii=False,indent=2));tmp.replace(DISPLAY_NAMES)
    return name

def set_extent(slug,item):
    data=json.loads(EXTENTS.read_text()) if EXTENTS.exists() else {}
    data[slug]=[places(False)[slug][0],*item[1:]]
    BASE.mkdir(parents=True,exist_ok=True)
    tmp=EXTENTS.with_suffix(".tmp")
    tmp.write_text(json.dumps(data,ensure_ascii=False,indent=2))
    tmp.replace(EXTENTS)

def extent_suffix(slug):
    data=json.loads(EXTENTS.read_text()) if EXTENTS.exists() else {}
    return "-area-"+hashlib.sha256(json.dumps(data[slug][1:],separators=(",",":")).encode()).hexdigest()[:10] if slug in data else ""

def region(slug):
    data=json.loads(REGIONS.read_text()) if REGIONS.exists() else {}
    return "bw" if data.get(slug)=="bw" else "by"

def region_label(slug):
    return "Baden-Württemberg" if region(slug)=="bw" else "Bayern"

def number_ocr(slug):
    data=json.loads(NUMBER_OPTIONS.read_text()) if NUMBER_OPTIONS.exists() else {}
    return data.get(slug,region(slug)!="bw") is not False

def set_number_ocr(slug,enabled):
    if not isinstance(enabled,bool):raise ValueError("Ungültige Nummernerkennung-Auswahl.")
    data=json.loads(NUMBER_OPTIONS.read_text()) if NUMBER_OPTIONS.exists() else {}
    data[slug]=enabled
    BASE.mkdir(parents=True,exist_ok=True)
    tmp=NUMBER_OPTIONS.with_suffix(".tmp")
    tmp.write_text(json.dumps(data,ensure_ascii=False,indent=2))
    tmp.replace(NUMBER_OPTIONS)

def register(slug,item,source_region="by"):
    if slug in places():return
    data=json.loads(REGISTRY.read_text()) if REGISTRY.exists() else {}
    data[slug]=list(item)
    BASE.mkdir(parents=True,exist_ok=True)
    if source_region=="bw":
        regions=json.loads(REGIONS.read_text()) if REGIONS.exists() else {}
        regions[slug]="bw"
        tmp=REGIONS.with_suffix(".tmp")
        tmp.write_text(json.dumps(regions,ensure_ascii=False,indent=2))
        tmp.replace(REGIONS)
    tmp=REGISTRY.with_suffix(".tmp")
    tmp.write_text(json.dumps(data,ensure_ascii=False,indent=2))
    tmp.replace(REGISTRY)

def source_version(slug):
    return ("phase1-3-castle-v3" if slug=="kallmuenz" else "phase1-3-centre-v2" if slug=="burglengenfeld" else "phase1-3-centre-v1")+extent_suffix(slug)

def reconstruction_dir(slug,gemini=True):
    castle=slug=="kallmuenz"
    version=("reconstruction-castle-gemini-v1" if castle else "reconstruction-eraser-gemini-v1") if gemini else ("reconstruction-castle-v7" if castle else "reconstruction-eraser-v7")
    if slug=="burglengenfeld":version+="-centre-v2"
    return BASE/slug/(version+extent_suffix(slug))
