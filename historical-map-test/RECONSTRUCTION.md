# Reconstruction v2 (private experimental)

From the repository root, stop the old server with Ctrl+C and run:
```bash
bash historical-map-test/start-reconstruction.sh
```
The original test remains unchanged. This opens the new 3D view after GIS processing,
then downloads MFLUX 0.25.0 and the quantized FLUX.2 Klein 4B model locally in the
background. 512×512 crops, 128-pixel overlap, one MLX model instance, cached output
tiles. A first download takes several GB and inference can take minutes or longer.
No paid API. Use `--geometry-only` for a no-model preview, `--rebuild` to explicitly
regenerate geometry (matching cached image edits are reused). Existing v1 rasters
and the Python 3.12 virtual environment are reused. The result is cached in
`.local/kallmuenz/reconstruction-v2/`; server is loopback-only.

## Scope / limitations
Historical line detection is still classical CV (not trained semantic AI);
multiple scales, text-island removal, polygon approximation and axis-aligned-to-
building rotated rectangles improve outlines, but accuracy is not established.
Modern footprints supply weak evidence and robust global translation; only an
independent historical footprint overlap qualifies a present building for reuse.
No claim of original roof height, date or architectural fidelity. LoD2 faces are
rendered with DOP roof imagery; inferred buildings receive gable roofs and neutral
facades. DGM1 is actual modern relief, not a reconstruction of historical relief.

Today's LoD2 (CC BY 4.0) plus OSM (ODbL) provide modern objects. Roads, paved
surfaces and buildings are removal candidates. Missing OSM features, uncertain
historical roads, unrecognized modern objects or bad alignment can cause false
edits or omissions. OSM relations without explicit way polygons are not recovered;
Wikidata monument hints are not implemented. No Denkmal-Atlas is used.

FLUX.2 Klein 4B Apache-2.0 image-conditioned editing is not native mask-inpainting.
The colored reference explicitly marks change zones, then the code feathers
overlapping tiles inside the binary change mask and copies back original pixels
outside it exactly. Generated content may misinterpret geometry or leave artifacts;
the new ground image is not historical evidence. If installation/inference fails,
the UI clearly labels the airphoto as provisional. No model is downloaded in
geometry-only mode. No cloud generation. This work has not been run on the Mac.
The historical data license remains restricted as documented in README.md;
do not publish or commercialize derived maps without appropriate clearance.

## v3 – Schlossberg / Context Eraser
The default launch now selects an 840 × 840 m extent retaining the old core and
including Schlossberg. Source/cache names are distinct from the original 500 m
version; existing v2 results stay on disk. Existing XYZ and terrain tiles are
reused. The new DOP20 extent and OSM result are fetched once.

Ground uses classical context-aware patch inpainting from real nearby DOP20
textures, no generated blue/yellow markers or MLX model. Water and land donors
are separated by OSM outer/inner polygons and historical/photographic evidence.
Unknown areas are treated conservatively; outside the difference mask all
pixels remain exact. The result can still show repeating patches, or errors if
a source mask or shoreline is wrong. The modelled roofs are unchanged; simple
windows are procedurally placed on eligible vertical wall faces and are not
evidence of actual historic facades. The castle zone is excluded from window
guessing. The larger terrain is rendered at 257 × 257 elevation samples.

### V4 – solid black buildings, irregular outlines, castle protection

The existing source raster and terrain cache are reused. The new reconstruction is saved separately as `reconstruction-castle-v4`. There are independent black-ink, red-outline and filled-tint passes; footprints retain their actual simplified corners. Fine marks can still be false positives. OSM is refreshed for castle and wall features; the summit (100 m around the castle) is excluded from ground removal, with explicitly mapped surviving walls shown at estimated height. This is a conservative preservation zone, not a reconstruction of the complete historic castle. Because large uncertain historic road polygons caused excessive replacement, the generator no longer creates new roads from those labels alone. Adaptive large photographic patches use local brightness, overlap and donor reuse penalties. No diffusion model, no CUDA, no model download. Pixel values outside the difference mask remain unchanged.

### V5 – terrain-aware footprints and AI photographic refinement

The new reconstruction cache is `reconstruction-castle-v5`; existing source imagery,
old reconstructions, the Python environment and MFLUX weights are retained. The
building detector uses stroke shape, continuous polygon edges, isolated interior
ink glyphs (not OCR), DGM slope and water overlap to reject false candidates.
Solid black church symbols have a separate rule; modern buildings are supporting
evidence only. The new thresholds are heuristic and can omit historical uphill
buildings or uncertain small footprints.

Ground: V4 measured photographic erasure first, then FLUX.2 Klein 4B (Apache-2.0)
via MFLUX 0.25.0, 4-bit MLX, small decoder and text encoder as in V2. The model sees
a real photo instead of painted colour codes, and edits 512px overlapping crops.
It is an image-conditioned editor, not native masked inference: the GIS mask
strictly limits the accepted output, with original pixels copied beyond it. Known
river surfaces stay in the photographic pass; the castle remains protected.
Local exposure and chroma correction, a blue-on-land check and soft tile blending
limit visual drift. Individual tiles are cached; there is no cloud inference.
If AI fails the existing geometry remains available, the UI reports the error,
and a rerun resumes cached AI tiles. No runtime tests on the Mac were performed.

### V6 – local Qwen3-VL and class-constrained photographic PatchMatch

Qwen3-VL-8B-Instruct-4bit (Apache-2.0, ~5.76 GB, MLX) runs locally via mlx-vlm 0.3.4 in a separate environment. It verifies marked contour candidates in overlapping historical map crops and suggests missed building bounding boxes and woodland polygons. Python refines suggested boxes to ink contours instead of rendering rectangles. Existing strong independent modern matches remain a safeguard. Forest polygons are coarse hypotheses. Model outputs are cached per crop; no Gemini or FLUX is called. Ground completion uses only real class-specific photograph patches, with PatchMatch-style propagation and random search, preferring meadows for removed infrastructure, forest only with historical indications, and conservatively preserving water. The browser updates after each completed ground class. Results are saved in reconstruction-castle-v6. Historical map recognition and runtime are not tested on the Mac; the model can miss or misclassify buildings and woodland. First launch downloads model weights locally.

### V7 – historical land use is the target, not individual object deletion

The locally loaded Qwen model also traces meadow, field, woodland, water,
yards and historical road centerlines from the unannotated map. The original
V6 building result cache is reused if available. Land-use polygons are coarse
inferences, not surveyed boundaries. A modern land-use map is derived from
OSM and orthophoto texture. The difference mask covers urban fabric (including
intervening gardens, parking and driveways), changes in whole land-use regions,
and historic roads even if a modern road overlaps. Unknown modern infrastructure
falls back to meadow; recognized historical field, forest, dirt path and courtyard
take priority. Natural matches and retained roofs/castle are preserved. Historical
water changes are conservative near mapped water and require corroboration;
bridges and shoreline changes remain approximate. New debug views show modern
land use and effective historical target. No FLUX/Gemini. No runtime tests.

## Öffentliche historische 3D-Ansicht (optional)

Fertige lokale Modelle lassen sich ohne erneute KI-Anfrage veröffentlichen.
Nach Abschluss der Berechnung:

```bash
bash historical-map-test/publish-reconstruction.sh kallmuenz hohenfels --year 1830
```

Der lokale Upload fragt nach der ausdrücklichen Veröffentlichungsfreigabe
und einem Supabase Secret-/Service-Role-Key. Der Schlüssel wird nicht
gespeichert, nicht ins Repository geschrieben und nicht an die Website
weitergegeben. Alternativ kann er lokal als SUPABASE_SECRET_KEY oder
SUPABASE_SERVICE_ROLE_KEY gesetzt sein. Nur veröffentlichungsfähige
Ableitungen hochladen; die Roh-Uraufnahmescans werden nicht übertragen.
Das Skript legt bei Bedarf den öffentlichen Bucket historical-places an,
exportiert die historische Geometrie, zwei WebP-Texturen, GeoJSON und
Quelleninformationen und registriert den Ort erst nach erfolgreichem Upload.
Der öffentliche Ortskatalog ist für Besucher schreibgeschützt.
Das angezeigte Jahr ist eine ungefähre zeitliche Einordnung (um 1830).

Facidra zeigt die zusätzliche historische 3D-Ansicht für veröffentlichte
Orte mit passender Lage und passendem Ortsnamen an. Die Viewer-Dateien
liegen auf main; die lokale Rekonstruktion bleibt auf historical-map-test.

### Hausnummern und Flurstücke (optional)
Bereits berechnete Orte können ohne erneute Bodenerstellung ergänzt werden:
`bash historical-map-test/start-parcels.sh --place hohenfels`.
Nach einer ausdrücklichen Bestätigung wird eine einzelne kostenpflichtige Gemini-Helium-Textanfrage an die Originalkarte gesendet; Standardmodell `gemini-helium` (überschreibbar per `FACIDRA_PARCEL_MODEL`). Keine automatische Wiederholung. Rohantwort und normalisierte Kartendaten werden lokal gespeichert. `--refresh` erzwingt bewusst eine neue Anfrage. Nach Neuladen der 3D-Seite sind Hausnummern, Flurstücksflächen und Grenzansicht verfügbar, soweit erkannt. Gelbe Flurgrenzen markieren vom Modell gelesene Zuordnungshinweise, blaue nur gleiche Nummern. Beides ist kein Eigentumsnachweis; dazu wären historische Katasterregister erforderlich. Die Flächen sind Schätzungen, abgeschnittene Flurstücke nur sichtbare Teilflächen. Erneutes Veröffentlichen exportiert die Zusatzdaten ohne neue KI-Anfrage.

### Hausnummern separat neu lesen
`bash historical-map-test/start-parcels.sh --place hohenfels --house-numbers`
analysiert nur Ausschnitte mit rekonstruierten Gebäuden. Standard: 4 × 4 Raster,
native Uraufnahme-Kacheln nach Möglichkeit Zoom 19; falls nicht verfügbar,
werden die vorhandenen Originalausschnitte vergrößert. Die Anzahl der
kostenpflichtigen Anfragen wird vor der Bestätigung angezeigt. Erfolgreiche
Ausschnitte werden einzeln gespeichert und beim Wiederholen nicht erneut
berechnet. Mit `--refresh` werden sie ausdrücklich neu gelesen; mit
`--zoom 20` wird eine höhere native Stufe versucht. Die bestehenden
Flurstücksdaten und der fertige Boden bleiben erhalten. Unklare Lesungen
werden nicht geraten; bei mehrdeutiger Gebäudezuordnung bleibt die Nummer
unbekannt.

### Nachscan fehlender Gebäude und dichterer Flurstücke
- `bash historical-map-test/start-parcels.sh --place hohenfels --missing-houses`: nur bislang nicht zugeordnete Gebäude, Bildtafeln mit einzelnen Zielgebäuden.
- `bash historical-map-test/start-parcels.sh --place hohenfels --parcel-tiles`: neun überlappende Kartenausschnitte (optional `--grid 4` für 16); Flurstücke werden aus lokalen Antworten zusammengeführt. Jede Anfrage wird vorab angekündigt und erfolgreiche Antworten gespeichert.
- Neuer Tab Gemini-Kataster: Originalkarte mit erkannten Flurstücken, Hausnummern, fehlenden Nummern und unzugeordneten Lesungen. Flurstück und Haus mit gleicher Nummer werden automatisch zusammen angezeigt; dies ist eine Näherung, kein historischer Eigentumsbeleg.

### Flurstücksnähte korrigieren (ohne neue KI-Anfrage)
- `bash historical-map-test/start-parcels.sh --place hohenfels --parcel-tiles --repair-only` verbindet überlappende gespeicherte Kachelantworten neu (Standard 3×3, Zoom 20; bei anderen Einstellungen dieselben Optionen wie beim ursprünglichen Lauf angeben). Fehlen Antwortdateien, stoppt der Befehl ohne API-Aufruf.
- Optional `--wide-overlap` statt `--repair-only` für neue, breiter überlappende Kartenausschnitte. Diese Option nutzt einen separaten Cache und fragt vor kostenpflichtigen Aufrufen nach.
- Gestrichelte Grenzen im Gemini-Kataster sind unsicher. Nicht erkennbare Grenzen werden nicht automatisch geschlossen oder als sichere historische Grundstücksgrenzen behandelt.

### Historische Wege und Höfe nachbearbeiten
`bash historical-map-test/start-reconstruction.sh --place hohenfels --refresh-roads` aktualisiert ausschließlich die rekonstruierten Wege und Hofflächen im bestehenden Bodenbild. Das Wegmaterial wird aus der historischen Bebauungsdichte und Hofnähe angenähert: außerhalb Erd-/Fahrweg, in dichten Ortsbereichen bzw. Hofzugängen plausibles, unregelmäßiges Pflaster. Keine neue KI-Anfrage oder PatchMatch-Neuberechnung; unveränderte Pixel, Gebäude und Kataster bleiben bestehen. Die Pflasterung ist eine visuelle Annahme, keine belegte historische Oberfläche.


### Automatische Ortssuche und Veröffentlichung

Ohne Argumente öffnet `bash historical-map-test/start-reconstruction.sh` das lokale Dashboard auf Port 8765. Ort in Bayern suchen (Photon/OSM, gelegentliche Anfragen), Vorschlag auswählen, Gemini- und Supabase-Schlüssel eingeben bzw. vorhandene Sitzungsschlüssel verwenden und kostenpflichtige Analyse sowie öffentliche Veröffentlichung bestätigen. Die Programme laufen nacheinander; es werden keine parallelen Orte und keine automatischen KI-Neuversuche gestartet. Neue Ortskoordinaten werden unter `.local/places.json` abgelegt. Fertige Szenen und vorhandene OCR-Antworten werden wiederverwendet. Der Upload geht über den bisherigen Supabase-Publisher; die Karte erscheint im Katalog erst nach erfolgreichem Upload aller Dateien. Das angezeigte Jahr bleibt eine Näherung (1830). Schlüssel bleiben im Prozessspeicher, nicht in der Registry. Die alten Terminal-Argumente `--place` bleiben verfügbar.

unbekannt.

### Vollständiges Gemini-Grenzbild
`bash historical-map-test/start-parcels.sh --place hohenfels` erstellt bei Bedarf eine separate 2K-Schwarz-Weiß-Grenzkarte und liest anschließend Bezeichnungen anhand des Originals und der Grenzkarte. Ohne `--refresh` werden beide Antworten wiederverwendet. `--boundaries-only` erzeugt ausschließlich das Grenzbild und die lokalen Flächen; `--refresh-ocr` liest nur die Nummern neu. Die alte Polygon-Methode ist über `--legacy` erreichbar. Der Tab «Gemini-Grenzbild» zeigt Original und unveränderte KI-Antwort. Die Geometrie kommt aus verbundenen Bildregionen mit gemeinsamen Rasterkanten, nicht aus OCR-Polygonen. Das Modell kann Linien auslassen oder verschieben; die Flächen sind keine amtlichen Katastergrenzen. G steht für Gemeinde, nicht 9. Die 3D-Rekonstruktion bleibt unverändert. Die automatische Ortssuche verwendet denselben Ablauf.

