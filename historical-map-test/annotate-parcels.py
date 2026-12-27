"""One optional Gemini text request: transcribe numbers and trace cadastral parcels."""
import argparse, base64, getpass, hashlib, json, os, io
from urllib.request import Request,urlopen
from urllib.error import HTTPError
from PIL import Image,ImageDraw
from reconstruction import OUT,SOURCE,write_json
from historical_details import build_details,read

PROMPT="""Inspect this original historical Bavarian cadastral map. Return JSON only, in the following structure:
{"house_numbers":[{"number":"122","point":[x,y]}],"parcels":[{"number":"123","boundary":[[x,y],[x,y],[x,y]],"house_number":null,"association_evidence":null,"open_at_edge":false}]}
Coordinates are normalized 0..1000 in the FULL image: x left to right, y top to bottom. No rotation or mirroring. House numbers: transcribe ONLY readable numbers actually printed in or explicitly attached to a building footprint, keep suffixes, and place the point inside that exact building. Do not confuse parcel numbers, map sheet numbers, elevations or names with house numbers. Parcels: trace the actual individual cadastral property boundaries, not land-use classes or administrative Flurgrenzen alone. Include fields, meadows, gardens, woodland parcels, yards and built-up plots. Trace shared edges consistently, do not overlap plots or invent invisible lines. List each polygon as compact vertices following visible edges, including tiny irregular plots. If a plot crosses the image edge, close at the edge and mark open_at_edge true. Preserve legible original parcel numbers as strings; use null if illegible. Only supply house_number and quote the actual visible ownership/reference notation in association_evidence when the map itself explicitly connects the parcel to a particular house. A matching numeral alone, proximity, or same apparent land use is NOT an ownership reference. Otherwise both must be null. Never fabricate ownership or numbers. Do not include house-number labels in the parcel list unless they are demonstrably parcel numbers too. Return valid complete JSON, no markdown. Use concise polygons with only necessary boundary vertices. Prioritize readable numbers and faithful geometry over guessing."""
def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("--refresh",action="store_true",help="Neue kostenpflichtige Anfrage")
    args=parser.parse_args()
    if not (OUT/"scene.json").exists():raise SystemExit("Zuerst die Rekonstruktion dieses Ortes starten.")
    source=SOURCE/"historic.png"; digest=hashlib.sha256(source.read_bytes()).hexdigest()
    meta=read(OUT/"manifest.json"); cache=OUT/"parcel-annotations.json"
    if not args.refresh and cache.exists() and read(cache).get("source_sha256")==digest:
        print("Gespeicherte Auswertung wird verwendet.",flush=True)
    else:
        model=os.getenv("FACIDRA_PARCEL_MODEL","gemini-helium")
        print(f"Eine kostenpflichtige Gemini-Textanfrage ({model}), ausschließlich die historische Karte. Kein automatischer Neuversuch.",flush=True)
        if input("Fortfahren? [j/N] ").strip().lower() not in ("j","y"):return
        key=os.getenv("GEMINI_API_KEY") or os.getenv("GOOGLE_API_KEY") or getpass.getpass("Gemini API-Key: ")
        im=Image.open(source).convert("RGB"); im.thumbnail((2048,2048)); buf=io.BytesIO();im.save(buf,"PNG")
        point={"type":"array","items":{"type":"number"}}
        schema={"type":"object","properties":{"house_numbers":{"type":"array","items":{"type":"object","properties":{"number":{"type":"string"},"point":point},"required":["number","point"]}},"parcels":{"type":"array","items":{"type":"object","properties":{"number":{"type":"string"},"boundary":{"type":"array","items":point},"house_number":{"type":"string"},"association_evidence":{"type":"string"},"open_at_edge":{"type":"boolean"}},"required":["boundary","open_at_edge"]}}},"required":["house_numbers","parcels"]}
        payload={"model":model,"input":[{"type":"image","mime_type":"image/png","data":base64.b64encode(buf.getvalue()).decode()},{"type":"text","text":PROMPT+" Omit optional string fields instead of returning null."}],"generation_config":{"thinking_level":"minimal","max_output_tokens":32768},"response_format":{"type":"text","mime_type":"application/json","schema":schema}}
        req=Request("https://generativelanguage.googleapis.com/v1beta/interactions",data=json.dumps(payload).encode(),headers={"Content-Type":"application/json","x-goog-api-key":key,"Api-Revision":"2026-05-20"},method="POST")
        print("Gemini liest Hausnummern und Flurstücksgrenzen …",flush=True)
        try:
            with urlopen(req,timeout=300) as r: response=json.load(r)
        except HTTPError as exc:
            (OUT/"parcel-error.json").write_bytes(exc.read());raise SystemExit(f"Gemini HTTP {exc.code}; Details: {OUT/'parcel-error.json'}; kein Neuversuch.")
        write_json(OUT/"parcel-response.json",response)
        if response.get("status") not in (None,"completed"):raise SystemExit("Gemini-Antwort unvollständig; Rohantwort gespeichert. Keine neue Maske.")
        raw=json.loads("".join(c.get("text","") for step in response.get("steps",[]) if step.get("type")=="model_output" for c in step.get("content",[]) if c.get("type")=="text"))
        if not isinstance(raw.get("house_numbers"),list) or not isinstance(raw.get("parcels"),list):raise SystemExit("Unbrauchbares JSON; Rohantwort gespeichert.")
        raw.update(source_sha256=digest,bbox=meta["bbox"],model=model,usage=response.get("usage"))
        write_json(cache,raw)
        print("Gemini-Verbrauch:",json.dumps(response.get("usage",{})),flush=True)
    from parcel_verify import verify
    verify(OUT,source,meta,write_json,read)
    details=build_details(OUT)
    write_json(OUT/"details.json",details)
    size=meta["size_m"]; n=2048
    im=Image.new("RGB",(n,n),"white"); draw=ImageDraw.Draw(im)
    for p in details["parcels"]:
        draw.line([((x/size+.5)*(n-1),(z/size+.5)*(n-1)) for x,z in p["ring"]],fill="black",width=2)
    im.save(OUT/"parcel-boundaries.png")
    print(f'{sum(bool(b.get("number")) for b in details["buildings"])} zugeordnete Hausnummern · {len(details["parcels"])} Flurstücke. Keine Bodenberechnung erforderlich.',flush=True)
if __name__=="__main__":main()
