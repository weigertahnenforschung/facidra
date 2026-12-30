"""One full historical sheet to Nano Banana; only a color mask is returned."""
import base64, hashlib, io, json, os, re, time
from urllib.parse import quote
from urllib.request import Request,urlopen
from urllib.error import HTTPError,URLError
import numpy as np
from PIL import Image
CLASSES=[('building','Gebäude','#000000'),('water','Wasser','#0000FF'),('meadow','Wiese','#00FF00'),('field','Acker','#FFFF00'),('forest','Wald','#006400'),('garden','Garten','#90EE90'),('road','Weg','#8B4513'),('bridge','Brücke','#FF8000'),('courtyard','Hof/Platz','#808080'),('unknown','Unbekannt','#FF00FF'),('church','Kirchliches Gebäude','#404040'),('cemetery','Friedhof','#00A6A6'),('wood_bridge','Holzbrücke','#C06020'),('stone_bridge','Steinbrücke','#7080E0'),('economy_building','Ökonomiegebäude','#D40000'),('castle_ruin','Burgruine','#663399'),('castle_tower','Burgturm','#00C8FF'),('well','Brunnen','#FF66CC'),('kitchen_garden','Nutz-/Beetgarten','#A4C639')]
MODEL="gemini-nano-banana-3"
def bw_prompt():
    return """Perform dense semantic segmentation of the historical Württemberg cadastral survey (Urflurkarte, 1:2500, early 19th century). This is a monochrome or grayscale lithographic map. INPUT COLOR IS NOT EVIDENCE FOR CLASSIFICATION: classify solely by the actual mapped geometry, line weights, hatching, repeated symbols, labels and topological context. Do not apply Bavarian colored-ink conventions. Output only a lossless square RGB PNG with the exact same geographic extent, all four corners, position, orientation and proportions. Preserve every individual footprint, parcel edge, irregular corner, narrow alley and river bank. No crop, shift, rotation, padding, redraw, modern geography, labels, gradients or texture. Use only these exact solid OUTPUT class colors:
""" + '\n'.join(f'{name}: {hexcolor}' for name,_,hexcolor in CLASSES) + """
Buildings: identify actual closed architectural footprints (solid black, hatched, shaded or outlined), including tiny adjacent structures. Keep each footprint separate; ordinary dark buildings are ordinary building #000000, not churches. Text, numbers, terrain hachures, boundary marks and tree symbols are never buildings. Use economy_building only when the mapped pattern, label or layout clearly distinguishes a barn/stable/service building from the principal house; no assumption based on grayscale intensity or missing number. Church only when the original has a religious label, distinct cross attached to the footprint, or recognizable ecclesiastical outline. Castles: mark actual ruin masonry and identifiable tower footprints, not hills or empty grounds.
Water: trace continuous channels between their actual banks, including narrow streams, the whole river, bends, millraces, ponds, islands and water interrupted by weirs; water may be entirely white. Do not mistake thin cadastral or administrative lines, steep terrain hatching or road corridors for water. Trace real crossings separately. Bridge material only when historically identifiable; otherwise generic bridge. Wells only distinct symbols, not survey dots.
Roads: follow the connected open corridor between edges and buildings, narrow lanes, alleys, tracks, paths and junctions. Preserve real width and connectivity; a single boundary or fence is not a road. Courtyards/squares are actual open domestic or market surfaces, not whole settlements.
Land: inspect every parcel, infer from actual historical land-use notation, vegetation marks, regular rows, repeated tree patterns, meadow grass marks, cultivated strips, orchard dots, garden beds, field names and context. Identify fields, meadows, forest, garden and kitchen garden separately, not by brightness. Dense tree symbols indicate forest, orchards or street trees do not. Blank farmland may be a field when supported by context; do not assume all blank land is field or water. Fine enclosure lines alone do not identify use. Kitchen gardens require visibly bounded bed patterns; courtyard only with urban/farm geometry. Cemetery only a clearly mapped burial plot with repeated grave-cross symbols or explicit burial notation; not any church enclosure. Unknown #FF00FF for genuinely indeterminate areas.
Inspect the whole sheet in sections, including outlying agricultural land. Preserve the exact pixel alignment of the source map. Output the colored mask only with the specified palette, no additional colors, symbols, outlines, annotations or invented objects.
"""

def nano_prompt(source_region="by"):
    if source_region=="bw":return bw_prompt()
    prompt="""Perform pixel-aligned dense semantic segmentation of the FIRST image, a historical Bavarian cadastral map. Return ONLY a lossless PNG semantic label map of exactly the same entire square geographic extent; no crop, zoom, translation, rotation, margins, legend, borders, handwriting or original texture. Subsequent reference images, if present, are pages of the historical symbol legend, not targets. Inspect them for authentic map notation. Preserve original object positions, scale, boundaries and shapes, including tiny or irregular buildings. Do not invent objects or use modern geography. Paint all pixels with the following EXACT solid RGB colors, no antialiasing, shades, labels or gradients:
""" + '\n'.join(f'{name}: {hexcolor}' for name,_,hexcolor in CLASSES) + """
unknown/ambiguous: #FF00FF. Black #000000 is ONLY actual residential and other secular public building footprints; use #D40000 for yellow mapped agricultural/service buildings and dark gray #404040 for religious buildings. Do not label numerals, text, mountain hachures, waterfalls, individual tree marks or parcel borders as buildings. Distinguish water from road and terrain. Keep each footprint precisely where it exists; preserve narrow roads and actual river banks. If a land class cannot reliably be inferred, use magenta. No regularized geometric approximations. Return the colored mask only, aligned to the first image."""
    prompt += "\nHistorical legend rules (Bavarian survey drawing instructions): Distinguish plain arable fields from meadow/pasture patterns, dense woodland (leaf or conifer symbols), brushwood and gardens. Repeated vegetation symbols inside a parcel are significant: do not flatten them into a plain field automatically. Use garden for clearly identifiable orchards, tree gardens, vineyards or hop gardens; use forest only for actually wooded land, not every tree mark; open grass or pasture with sparse trees remains meadow unless the legend indicates another use. Do not invent a class for uncertain symbols; preserve unknown areas. A church can be a compact filled or hatched architectural footprint, sometimes inside a separately outlined churchyard; identify it by religious symbols and context rather than fill color. Only the architectural footprint belongs to church. A clearly depicted chapel footprint is church; a visibly ruined castle wall or building footprint is castle_ruin, not its surrounding hill or plot; a standalone chapel map symbol without a visible footprint must not become an invented building polygon. Separate yellow farm/service building footprints (economy_building) from red residential and secular public building footprints (building). Pale or hatched footprints need context; never classify yellow fields or boundary lines as outbuildings. True roads have their own mapped corridor; coloured cadastral boundaries, fences, parcel lines and height hachures are not roads, buildings or water. Follow the historical legend. Buildings and land use are equally important. Cover the entire first image with confidently identifiable regions, including fields, meadows, forest, gardens, courtyards, roads and water wherever present. Do not stop after buildings. Use economical polygons for large regions and preserve genuinely uncertain areas."
    prompt += """
AUTHORITATIVE TEXT GUIDE TO THE BAVARIAN URAUFNAHME (three-page historical drawing legend, including 1808 instructions). Source-map ink colors are NOT semantic output colors. Interpret geometry, line style, symbols and surrounding context together.

CHURCH DISAMBIGUATION — FIRST inspect the actual source map as a whole, not only the legend. Survey editions vary: some draw nearly ALL ordinary houses in solid black or dark ink instead of red. Determine which convention this sheet and locality uses. In monochrome or predominantly black settlements, black building footprints default to ordinary building (#000000), not church (#404040). Look for a distinct religious cross on/in or explicitly attached to a building, a church/chapel label, or a clearly recognizable ecclesiastical nave, chancel or tower configuration. Do not confuse grave crosses, isolated field crosses, cadastral marks or crossing boundary lines with a church. A cross can identify a small simple rectangular chapel as well; do not require a large cruciform building. Check the result across the settlement: rows of ordinary adjoining houses and farm buildings must NOT become churches. If many houses have the same black fill, that fill is the ordinary building convention; uncertainty defaults to ordinary building. Keep color rules local when mixed drawing conventions occur.

BOUNDARIES AND ENCLOSURES (critical): A pale blue band along a thin line is a Flurgrenze (subdivision of a tax municipality), NOT a river. Blue/cyan also denotes fishing-right boundaries. Such lines may cross villages, roads, buildings or fields without any physical watercourse. Pink/red bands denote state, district, court or tax-municipality boundaries, with different black dash/bar patterns. Thin brown/orange denotes house boundaries; yellow denotes disputed boundaries; turquoise denotes town-quarter or street delimitation; green denotes main-field or hunting boundaries; orange denotes Gewann boundaries; ochre denotes tithe boundaries; yellow-green denotes alpine grazing boundaries. Do not paint these administrative lines as water, road, building or forest. Continue the underlying land class across them where identifiable. Boundaries cutting parcels may be elongated dotted lines; lithographic versions may omit colored bands. Fences, park fences, pickets, hedges, plank fences and walls around gardens/yards have characteristic ticks, dots or double strokes; they are not roads.

ROADS AND PATHS (critical): Recognize the complete connected network, especially narrow lanes between houses, village streets, junctions and paths continuing into fields. Chaussee: prominent paired parallel edges, often with milestones or signposts. Vicinal roads and communication roads: paired lines of varying weight. Allees may have rows of tree symbols alongside a road. Field and woodland tracks may be thin paired or broken/dotted lines; footpaths may be very fine discontinuous lines; corduroy roads have textured sections; sunken roads have shaded/hatched sides. Follow actual visible corridors and their width; for a single-line footpath use a narrow mask centered on the trace. Do not require brown ink or a filled surface. At village junctions trace the connected open corridor between building footprints, including short links and narrow alleys; do not classify entire yards as roads. A parcel boundary or fence alone is insufficient evidence of a path. Railway tracks are not ordinary roads. Turquoise street delimitation can support road recognition only when actual street geometry is present.

WELLS: Mark each actual small circular or polygonal well/fountain symbol (typically a dark rim with blue interior, often on a street or market square) as well #FF66CC, including its enclosed footprint. Do not confuse these with survey points, milestones, decorative circles or ponds. Do not invent wells. Preserve the exact location even for tiny symbols.\n\nWATER: Rivers and streams have coherent channels, banks, often pale blue wash within the channel, meanders and connections to other water features. Narrow genuine streams can be single traces; distinguish them from blue administrative lines by hydrological continuity and channel evidence. Ponds have enclosed water surfaces; canals have defined channels. Old abandoned channels, dried ponds, underground canals, dams, embankments, weirs, fascine works, bank protection and water-control structures are not automatically open water. Bridges (wood, stone, iron, chain, pontoon and footbridges) cross actual channels; label only the crossing structure as wood_bridge or stone_bridge if material is supported by the historical symbol, otherwise bridge. Mills and sawmills may have separate building footprints and wheel symbols; a wheel symbol is not a pond or building by itself.

BUILDINGS: In the monochrome legend inhabited and uninhabited buildings have distinct solid or shaded footprint symbols. If the source uses red/yellow building symbols, distinguish filled yellow architectural footprints (economy_building #D40000: barns/Stadel, stables, sheds, carriage houses, stores and bakehouses) from red residential or secular public building footprints (building #000000, e.g. town halls). The output red is intentionally a class ID, not the source map color. Preserve each adjacent red and yellow footprint separately, even if they share a wall. Do not treat yellow parcel fill, yellow boundary bands or unfilled ruin outlines as economy buildings. A church/chapel takes precedence only when independently identifiable as religious. Dark or solid black ink is NOT sufficient: monochrome surveys can show ordinary buildings in black too. Default uncertain architectural footprints to building, not church. Churchyards containing repeated clearly mapped grave crosses are cemetery, separately from any church footprint. Preserve each visible footprint, including small outbuildings, not whole parcels. Geometric survey points, wells, mining symbols, standalone field chapels, crosses, boundary stones, trees, milestones and lettering are not building footprints. Do not fill the empty interior of a ruin unless the mapped footprint supports it.

KITCHEN GARDENS: explicitly identify small enclosed green areas filled with regular narrow parallel green/olive stripes, subdivided beds, or paths between planted beds next to the houses. Mark these planted bed footprints as kitchen_garden #A4C639, not meadow, arable field or ordinary garden. Preserve intervening mapped paths, and do not invent ornamental or vegetable species. Distinguish orderly beds from orchard tree dots, vineyard and hop symbols, lawns, and hachures. Ordinary gardens/orchards without visible beds remain garden.\n\nBUILDING CONTEXT: inspect each entire estate before deciding building classes. The thin house-property boundaries can be red, reddish-brown or orange depending on survey edition; distinguish them from filled red buildings. Typically the numbered inhabited main house faces the street; a neighboring unnumbered pale yellow or lighter footprint within the same enclosure is an uninhabited agricultural/service building (economy_building #D40000), even when large or sharing a wall. Read the local color convention and compare adjacent footprints rather than expecting absolute yellow. A number may be in the yard, so missing number alone is not proof; do not convert independent unnumbered houses, churches, or public buildings into barns. Separate adjoining main and secondary footprints.\n\nLAND USE: Blank agricultural parcels denote fields; deciduous and coniferous woodland have distinct repeated tree patterns; brushwood has shrub symbols. Meadows, marshy meadows, pastures/waste ground and bogs have distinct sparse or dense vegetation marks; use meadow for clearly grassy land, forest for actual woodland, and unknown for ambiguous bog/waste surfaces. Gardens have bounded patterned beds; vineyards and hop gardens have repeated specialized plant/support symbols. Use garden for these identifiable cultivated plots. Courtyards are actual open domestic or farmyard surfaces, not entire settlements. Quarry, clay pit, sand pit, rock hachures, lime kiln and charcoal-site symbols do not by themselves imply any of the target land classes.

WATER IS A HIGH PRIORITY: Trace the entire interior between both river banks, even when the channel is white, uncolored, hatched or interrupted by weir symbols. Follow connected rivers from image edge to edge and through confluences. Waterfalls, rapids, weirs and millrace water remain blue (#0000FF) on the wetted surface. Do not mark the broad channel magenta just because it lacks blue ink. Preserve real islands as land. Only actual historical bridge decks interrupt the blue channel. Check every large unclassified region for paired river banks and connected channels before accepting unknown.

Before returning the mask, visually recheck every blue line crossing a settlement and every connected village lane. Preserve the exact source alignment. Use the specified output palette only; genuinely uncertain pixels remain magenta. This text guide applies even when no PDF reference is uploaded.
"""
    prompt += """
SPECIAL HISTORICAL FEATURES: Cemetery #00A6A6: HIGH PRECISION: ONLY an area containing many clearly visible small grave crosses clustered together, in repeated rows or a dense group (at least about six recognizable grave-cross symbols). An enclosure, church, chapel, tree symbols, fence ticks, hatching, isolated crosses or lettering NEVER suffice. A chapel is NOT required. Trace the entire burial plot only when this direct pattern is visible. Preserve any actual chapel separately as #404040. If the dense grave-cross pattern is absent or uncertain, use the actual other land class or unknown, not cemetery. Church #404040: HIGH PRECISION, only a clearly identifiable religious footprint supported by a church label, unmistakable church symbol, distinctive nave/tower plan or churchyard context. NEVER classify ordinary dark or black buildings as churches just because of their ink color. Solid black text, slope hachures and weirs are not churches. Retain the genuine footprint, including towers and irregular annexes. Distinguish historically depicted timber crossings (wood_bridge #C06020, wood bridge / footbridge symbol or clearly drawn timber deck) from masonry bridges (stone_bridge #7080E0, masonry bridge symbol, recognizable massive piers/structure). A thin path across water is not automatically a timber bridge; if the crossing is clearly a bridge but material is ambiguous, use bridge #FF8000. Do not invent bridge materials, piers or shapes; preserve the deck and banks precisely. Water must continue right to each bridge edge. Keep these special classes separate from roads, buildings and meadow.
"""
    prompt += "\nCASTLES: Mark the actual visible architectural masonry of a castle ruin (castle_ruin #663399), not the entire castle grounds, cliff, slopes, hill shading, empty courtyard or wall shadows. Mark clearly drawn circular or near-circular castle tower footprints separately as castle_tower #00C8FF. A round shape alone away from a castle is not a tower. Keep individual tower and wall boundaries and any visible hollow interiors, and distinguish surviving building footprints and defensive walls from landscape hachures. No invented towers, roofs or masonry."
    prompt += "\nSTRICT IMAGE EDIT, NOT A REDRAW: Use the first image as an immutable spatial template. Output a single flat RGB PNG raster mask, not SVG, JSON, polygons or text. Keep the original square 1:1 aspect ratio, all four corners, exact geographic extent, orientation and relative coordinates. Recolor the existing pixels in place. No shifting, stretching, perspective correction, cropping, padding, rotation, mirroring, or simplification of footprints. At any output resolution every normalized pixel coordinate must refer to the identical location in the original full-resolution map. Use only the exact solid class colors, with no gradients or antialiasing. Preserve narrow paths and tiny buildings. The output will be used as pixel-aligned supervision for a segmentation neural network."
    return prompt


API_BASE="https://generativelanguage.googleapis.com"

INPUT_TOKEN_LIMIT=131072

def api_request(action,payload,key,timeout):
    req=Request(f"{API_BASE}/v1beta/models/{MODEL}:{action}",
                data=json.dumps(payload,separators=(",",":")).encode(),
                headers={"x-goog-api-key":key,"Content-Type":"application/json","Api-Revision":"2026-05-20"},
                method="POST")
    with urlopen(req,timeout=timeout) as f:return json.load(f)

def upload_image(data,mime,key):
    headers={"x-goog-api-key":key,"X-Goog-Upload-Protocol":"resumable","X-Goog-Upload-Command":"start","X-Goog-Upload-Header-Content-Length":str(len(data)),"X-Goog-Upload-Header-Content-Type":mime,"Content-Type":"application/json"}
    req=Request(f"{API_BASE}/upload/v1beta/files",data=json.dumps({"file":{"display_name":"historical-map"}}).encode(),headers=headers,method="POST")
    with urlopen(req,timeout=60) as f:
        upload_url=f.headers.get("X-Goog-Upload-URL")
    if not upload_url:raise RuntimeError("Gemini Files API lieferte keine Upload-URL.")
    req=Request(upload_url,data=data,headers={"X-Goog-Upload-Offset":"0","X-Goog-Upload-Command":"upload, finalize","Content-Type":mime},method="POST")
    with urlopen(req,timeout=120) as f:
        file=json.load(f).get("file",{})
    if not file.get("uri") or file.get("state","ACTIVE")!="ACTIVE":
        raise RuntimeError("Gemini-Datei ist nicht verfügbar; keine Bildgenerierung ausgeführt.")
    return file["uri"]

def error_detail(exc,key):
    detail="Keine zusätzliche Fehlermeldung."
    error_status=""
    try:
        error=json.loads(exc.read(65536)).get("error",{})
        detail=str(error.get("message",detail)).replace(key,"[API-Key]")
        error_status=str(error.get("status","")).replace(key,"[API-Key]")
    except (ValueError,TypeError,AttributeError,OSError):pass
    detail=re.sub(r"[A-Za-z0-9+/=_-]{100,}","[Daten entfernt]",detail)[:1500]
    error_status=re.sub(r"[^A-Za-z0-9_-]","",error_status)[:80]
    return error_status,detail

def interaction_failure(response,job_path,ident,key,log):
    """Preserve Google's actual terminal error before releasing the active job."""
    state=str(response.get("status") or "unknown")
    def clean(value):
        text=str(value or "").replace(key,"[API-Key]") if key else str(value or "")
        text=re.sub(r"[A-Za-z0-9+/=_-]{100,}","[Daten entfernt]",text)
        return re.sub(r"\s+"," ",text).strip()[:1800]
    errors=response.get("errors") or response.get("error") or []
    if not isinstance(errors,list):errors=[errors]
    details=[]
    for error in errors[:10]:
        if isinstance(error,dict):
            entry={field:clean(error.get(field)) for field in ("code","status","message","reason","details") if error.get(field) is not None}
        else:entry={"message":clean(error)}
        if entry:details.append(entry)
    for step in (response.get("steps") or []):
        if not isinstance(step,dict):continue
        for field in ("error","errors","finish_reason","stop_reason","block_reason"):
            if step.get(field):details.append({field:clean(step[field])})
    for field in ("finish_reason","stop_reason","block_reason","incomplete_details"):
        if response.get(field):details.append({field:clean(response[field])})
    report={"id":ident,"status":state,"model":response.get("model"),"errors":details,"usage":response.get("usage"),"recorded_at":time.time()}
    path=job_path.with_name(job_path.stem+"-failed.json")
    tmp=path.with_suffix(".tmp")
    tmp.write_text(json.dumps(report,ensure_ascii=False,indent=2));tmp.replace(path)
    detail=" | ".join(" · ".join(f"{k}: {v}" for k,v in entry.items() if v) for entry in details)
    if not detail:detail="Google hat keinen konkreten Fehlergrund geliefert."
    log(f"Gemini-Fehler ({state}): {detail[:3000]}")
    log(f"Gemini-Auftrag und Fehlerdiagnose gespeichert: {path}")
    if state!="requires_action":job_path.unlink(missing_ok=True)
    raise RuntimeError(f"Gemini-Hintergrundauftrag {state}: {detail[:1800]}. Keine automatische Neuanfrage.")

def background_interaction(key,payload,job_path,signature,log=print):
    """Submit once, persist the ID, and retry only read-only status requests."""
    headers={"x-goog-api-key":key,"Content-Type":"application/json","Api-Revision":"2026-05-20"}
    job=json.loads(job_path.read_text()) if job_path.exists() else {}
    if job and job.get("signature")!=signature:
        raise RuntimeError("Ein älterer Gemini-Auftrag ist gespeichert. Bitte zuerst mit den ursprünglichen Eingaben fortsetzen.")
    ident=job.get("id")
    if ident:
        log("Gemini: gespeicherten Hintergrundauftrag fortsetzen (keine neue Generierung).")
    else:
        body={**payload,"background":True,"store":True}
        req=Request(f"{API_BASE}/v1beta/interactions",data=json.dumps(body,separators=(",",":")).encode(),headers=headers,method="POST")
        with urlopen(req,timeout=120) as f:response=json.load(f)
        ident=response.get("id")
        if not ident:
            if response.get("status")=="completed":return response
            if response.get("status") in ("failed","cancelled","canceled","incomplete","requires_action"):
                interaction_failure(response,job_path,None,key,log)
            raise RuntimeError("Gemini lieferte keine Auftrags-ID; keine automatische Wiederholung.")
        tmp=job_path.with_suffix(".tmp")
        tmp.write_text(json.dumps({"id":ident,"signature":signature}))
        tmp.replace(job_path)
        log("Gemini-Hintergrundauftrag gespeichert. Warte auf Ergebnis …")
        if response.get("status")=="completed":return response
        if response.get("status") in ("failed","cancelled","canceled","incomplete","requires_action"):
            interaction_failure(response,job_path,ident,key,log)
    deadline=time.monotonic()+45*60
    last_status=None
    last_report=0
    while time.monotonic()<deadline:
        try:
            req=Request(f"{API_BASE}/v1beta/interactions/{quote(ident,safe='')}",headers=headers,method="GET")
            with urlopen(req,timeout=120) as f:response=json.load(f)
        except HTTPError as exc:
            if exc.code not in (408,429,500,502,503,504):raise
            log(f"Gemini-Status HTTP {exc.code}; erneuter Statusabruf, keine neue Generierung.")
            time.sleep(20);continue
        except (URLError,TimeoutError,OSError,json.JSONDecodeError):
            log("Gemini-Statusabruf unterbrochen; erneuter Abruf in 20 Sekunden.")
            time.sleep(20);continue
        state=response.get("status")
        if state=="completed":return response
        if state in ("failed","cancelled","canceled","incomplete","requires_action"):
            interaction_failure(response,job_path,ident,key,log)
        now=time.monotonic()
        if state!=last_status or now-last_report>=60:
            log(f"Gemini-Hintergrundauftrag: {state or 'wartet'} …")
            last_status=state;last_report=now
        time.sleep(10)
    raise RuntimeError("Gemini-Auftrag läuft möglicherweise noch. ID gespeichert; denselben Ort erneut starten, um den Auftrag fortzusetzen.")

def whole_mask(source,out,n,log,refresh=False):
    raw_path=out/"gemini-raw.png"
    meta_path=out/"gemini-meta.json"
    status=out/"gemini-status.json"
    pending=out/"gemini-received.bin"
    pending_meta=out/"gemini-received.json"
    job_path=out/"gemini-interaction.json"
    def save_status(stage):
        tmp=status.with_suffix(".tmp");tmp.write_text(json.dumps({"stage":stage}));tmp.replace(status)
    data=source.read_bytes()
    digest=hashlib.sha256(data).hexdigest()
    try:
        received=json.loads(pending_meta.read_text()) if pending.exists() and pending_meta.exists() else {}
        if received.get("source_sha256")==digest and received.get("palette_version") in (4,5,6) and received.get("requested_size")=="4K":
            raw=pending.read_bytes();meta=received
            log("Bereits empfangene Gemini-Maske wird lokal weiterverarbeitet (keine neue Anfrage).")
        elif raw_path.exists() and not refresh and meta_path.exists() and json.loads(meta_path.read_text()).get("requested_size")=="4K":
            meta=json.loads(meta_path.read_text()) if meta_path.exists() else {}
            if meta.get("source_sha256")!=digest:
                raise RuntimeError("Die gespeicherte Gemini-Maske gehört nicht nachweislich zu dieser Karte. Cache manuell sichern und entfernen.")
            log("Gespeicherte 4K-Gemini-Maske wird verwendet (keine API-Kosten).")
            raw=raw_path.read_bytes()
        else:
            key=(os.environ.get("GEMINI_API_KEY") or os.environ.get("GOOGLE_API_KEY") or "").strip()
            if not key:raise RuntimeError("GEMINI_API_KEY fehlt; Startskript verwenden.")
            save_status("Nano Banana: kompletter historischer Plan wird einmalig in 4K verarbeitet …")
            # Keep the full source resolution and all four corners. JPEG saves
            # transport bytes, not map pixels; the generated mask remains PNG.
            from pipeline import historical, Z, REGION
            hd=source.parent/"historic-ocr-z19.png"
            if not hd.exists():
                pixels,_=historical(zoom=Z+1,pixels=4096)
                tmp=hd.with_suffix(".tmp");Image.fromarray(pixels).save(tmp,format="PNG");tmp.replace(hd)
            with Image.open(hd) as original:
                image=original.convert("RGB")
                buf=io.BytesIO();image.save(buf,format="JPEG",quality=95,subsampling=0,optimize=True)
                payload_image=buf.getvalue();mime="image/jpeg"
                source_size=list(image.size)
            prompt=nano_prompt(REGION)
            log(f"Nano Banana 3: vollständige Karte ({source_size[0]} × {source_size[1]}, {len(payload_image)/1024/1024:.2f} MiB JPEG), {len(prompt)} Prompt-Zeichen, Interactions API; 4K-Rasterausgabe.")
            signature=hashlib.sha256((digest+MODEL+prompt).encode()).hexdigest()
            stage="filesUpload"
            estimated=None
            try:
                payload=None
                if not job_path.exists():
                    save_status("Historische Karte wird über die Gemini Files API hochgeladen …")
                    uri=upload_image(payload_image,mime,key)
                    log("Gemini Files API: Bild hochgeladen; Generierung referenziert Datei-URI statt Base64.")
                    contents=[{"role":"user","parts":[{"fileData":{"mimeType":mime,"fileUri":uri}},{"text":prompt}]}]
                    payload={"model":MODEL,"input":[{"type":"image","mime_type":mime,"uri":uri},{"type":"text","text":prompt}],"generation_config":{"thinking_level":"high"},"response_format":{"type":"image","mime_type":"image/png","image_size":"4K","aspect_ratio":"1:1"}}
                    stage="countTokens"
                    save_status("Gemini prüft die Eingabetoken vor der Bildgenerierung …")
                    try:
                        count=api_request("countTokens",{"contents":contents},key,60)
                    except HTTPError as exc:
                        error_status,detail=error_detail(exc,key)
                        lower=detail.lower()
                        # Some image models do not expose countTokens. In that case
                        # still permit precisely one explicit generation, not a retry.
                        if exc.code in (400,404,405,501) and ("counttokens" in lower or "count tokens" in lower) and any(t in lower for t in ("not supported","unsupported","not implemented","not found","not available")):
                            log("Nano Banana: countTokens für dieses Modell nicht verfügbar; eine Modellanfrage ohne Vorabzählung.")
                        else:
                            (out/"gemini-error.json").write_text(json.dumps({"stage":stage,"http":exc.code,"status":error_status,"message":detail},ensure_ascii=False))
                            raise RuntimeError(f"Gemini countTokens HTTP {exc.code}: {detail}. Keine Bildgenerierung ausgeführt.") from None
                    else:
                        estimated=count.get("totalTokens",count.get("total_tokens"))
                        if not isinstance(estimated,int) or isinstance(estimated,bool) or estimated<=0:
                            log("Gemini: keine verwertbare Vorabzählung; eine Modellanfrage ohne Token-Schätzung.")
                            estimated=None
                        else:
                            log(f"Gemini Eingabetokens (Vorabzählung): {estimated:,} / {INPUT_TOKEN_LIMIT:,}")
                            if estimated>INPUT_TOKEN_LIMIT:
                                detail=f"Gemini zählt {estimated:,} Eingabetokens für eine 4K-Karte. Modelllimit {INPUT_TOKEN_LIMIT:,}; keine Bildgenerierung ausgeführt."
                                (out/"gemini-error.json").write_text(json.dumps({"stage":stage,"estimated_tokens":estimated,"limit":INPUT_TOKEN_LIMIT,"message":detail},ensure_ascii=False))
                                raise RuntimeError(detail)
                stage="interactions"
                save_status("Nano Banana: eine 4K-Modellanfrage läuft …")
                response=background_interaction(key,payload,job_path,signature,log)
            except HTTPError as exc:
                error_status,detail=error_detail(exc,key)
                (out/"gemini-error.json").write_text(json.dumps({"stage":stage,"http":exc.code,"status":error_status,"message":detail},ensure_ascii=False))
                log(f"Gemini {stage} HTTP {exc.code} {error_status}: {detail}")
                raise RuntimeError(f"Gemini {stage} HTTP {exc.code} {error_status}: {detail}. Kein automatischer Neuversuch.") from None
            except (URLError,TimeoutError) as exc:
                hint="Auftrags-ID gespeichert; beim nächsten Start wird nur der Status abgefragt." if job_path.exists() else "Keine Auftrags-ID erhalten; Ausführung und Kosten des abgesendeten Auftrags unbekannt."
                raise RuntimeError(f"Gemini {stage}: Verbindung/Timeout ({type(exc).__name__}). {hint} Kein automatischer Neuversuch.") from None
            images=[c for step in response.get("steps",[]) if step.get("type")=="model_output" for c in step.get("content",[]) if c.get("type")=="image" and c.get("data")]
            if len(images)!=1:
                raise RuntimeError(f"Gemini lieferte {len(images)} statt einer Bildmaske (Status: {response.get('status')}); kein Neuversuch.")
            raw=base64.b64decode(images[0]["data"],validate=True)
            usage=response.get("usage",{})
            meta={"model":MODEL,"requested_size":"4K","source_sha256":digest,"usage":usage,"palette_version":6,"image_transport":"interactions_files_uri","source_size":source_size,"input_mime":mime,"input_bytes":len(payload_image),"estimated_input_tokens":estimated}
            # Save the paid answer before any validation or decoding can fail.
            tmp=pending.with_suffix(".tmp");tmp.write_bytes(raw);tmp.replace(pending)
            tmp=pending_meta.with_suffix(".tmp");tmp.write_text(json.dumps(meta));tmp.replace(pending_meta)
            job_path.unlink(missing_ok=True)
            log("Gemini-Verbrauch: "+json.dumps(usage,ensure_ascii=False))
        with Image.open(io.BytesIO(raw)) as im:
            if im.format not in ("PNG","JPEG","WEBP") or im.width!=im.height or not 3600<=im.width<=4608:
                raise ValueError(f"Erwartet quadratische 4K-Rastermaske; erhalten: {im.format} {im.size}. Keine erneute Anfrage.")
            meta.setdefault("output_format",im.format)
            if im.format!="PNG":log(f"Gemini lieferte {im.format}; wird ohne erneute Kompression als PNG gespeichert und auf die Farbpalette abgebildet.")
            if "A" in im.getbands() or "transparency" in im.info:
                rgba=im.convert("RGBA");rgb=Image.new("RGB",im.size,(255,0,255));rgb.paste(rgba,mask=rgba.getchannel("A"))
            else:rgb=im.convert("RGB")
            meta["actual_size"]=list(im.size)
            a=np.asarray(rgb)
            if im.format!="PNG":
                normalized=io.BytesIO();rgb.save(normalized,format="PNG");raw=normalized.getvalue()
        colors=np.array([[int(c[i:i+2],16) for i in (1,3,5)] for _,_,c in CLASSES],np.int32)
        if meta.get("palette_version",1)<3:colors=colors[:14]
        elif meta.get("palette_version",1)<4:colors=colors[:15]
        elif meta.get("palette_version",1)<5:colors=colors[:17]
        elif meta.get("palette_version",1)<6:colors=colors[:18]
        # Exact palette plus a small tolerance for imperfect model colors. Unknown is never inferred as a class.
        height,width=a.shape[:2]
        ids=np.full((height,width),9,np.uint8)
        for y in range(0,height,128):
            block=a[y:y+128].astype(np.int32)
            best=np.full(block.shape[:2],45**2+1,np.int32);index=np.full(block.shape[:2],9,np.uint8)
            for i,c in enumerate(colors):
                dist=((block-c)**2).sum(axis=2);sel=dist<best;index[sel]=i;best[sel]=dist[sel]
            ids[y:y+128]=index
        coverage=float((ids!=9).mean())
        if coverage<.01:raise ValueError("Keine verwertbare Farbmaske erhalten.")
        meta["coverage"]=coverage
        if refresh or received.get("source_sha256")==digest or not raw_path.exists() or raw_path.read_bytes()!=raw:
            if raw_path.exists():
                backup=out/"gemini-raw-before-special.png"
                if not backup.exists():backup.write_bytes(raw_path.read_bytes())
            tmp=raw_path.with_suffix(".tmp");tmp.write_bytes(raw);tmp.replace(raw_path)
        meta_path.write_text(json.dumps(meta))
        pending.unlink(missing_ok=True);pending_meta.unlink(missing_ok=True);job_path.unlink(missing_ok=True)
        save_status("4K-Maske gespeichert. Gebäude und Flächengrenzen werden lokal vektorisiert …")
        log(f"Gemini-Maske: {coverage:.1%} zugeordnete Pixel. Lokale Weiterverarbeitung.")
        Image.fromarray(ids).save(out/"gemini-native-ids.png")
        return np.asarray(Image.fromarray(ids).resize((n,n),Image.Resampling.NEAREST)),meta
    except Exception as exc:
        save_status("Fehler: "+str(exc)[:280])
        raise

