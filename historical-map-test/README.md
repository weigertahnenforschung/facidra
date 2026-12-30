# Historical-map experiment: Kallmünz (stages 1–3)

This test is completely separate from Facidra's production editor. It reuses the
DOP20 WMS endpoint/layer and georeferenced image request approach of
`facidra-family-map.js`. It does not load that script or modify any of its
functions. The flat, synchronized views are intentional: evaluate the segmentation
before introducing any terrain perspective, OSM alignment, reconstruction or 3D.

## Local launch (Mac M3, 16 GB)

Install Python 3.12 (native arm64), then from the repository root:

```bash
bash historical-map-test/start.sh
```

This installs the CPU-only GIS/image libraries in a private virtual environment,
fetches a single 500 × 500 m test extent, calculates and exports it, and opens
http://127.0.0.1:8765. The Python server listens only on loopback. No paid API,
CUDA, model inference, uploaded image, manually traced polygon or cloud AI is
used. Internet access is needed for the initial source/dependency download.
A completed manifest and all required files must exist for the cached result to
be reused. `bash historical-map-test/start.sh --rebuild` explicitly recomputes
using cached raw imagery; it does not fetch another place. `Ctrl+C` stops the server.

Data lives exclusively in `.local/`, excluded by this directory's .gitignore.
Do not publish that folder. Each result includes lossless exact-color PNG,
categorical mask GeoTIFF, EPSG:25832 grid/extent and source metadata, valid
EPSG:4326 GeoJSON polygons with area, dimensions, orientation (undirected
bearing 0–180°, UTM grid north), centroid, class and review status, DOP20 PNG,
historic PNG and true DGM1 elevation GeoTIFF. PNG companion world files are local.
Run `.venv/bin/python test_pipeline.py` from this folder to verify palette,
georeferencing, area and exact raster → GeoJSON → raster roundtrip.

## Data and license distinction

- DOP20 RGB: BVV public WMS, layer by_dop20c, CC BY 4.0.
- DGM1: BVV public 1 km original GeoTIFF tiles, CC BY 4.0, metres DHHN2016.
- Historic map: public BayernAtlas display layer `historisch`, XYZ metadata
  fetched from the BayernAtlas service and reprojected from EPSG:3857.
  The Uraufnahme is **not confirmed to be CC BY 4.0**. Its dataset metadata
  lists separate conditions and the official GDI-DE response states purchased
  Uraufnahme sheets are CC BY-ND 4.0; screenshot/PDF use is restricted.
  This tool is limited to private local analysis, not a publication license.
  Do not publish, sell or sublicense the historical derivatives without rights
  clearance. This experiment is not a legal determination.
- Sources: https://geodaten.bayern.de/opengeodata/
  https://www.geoportal.bayern.de/geoportalbayern/details-suche?0=&resId=84004ab2-3c10-4eaf-b7bb-b450da532dd8
  https://redmine.gdi-de.org/issues/10806
  https://geoportal.bayern.de/geoportalbayern/seiten/nutzungsbedingungen
- Historical symbols: https://geodaten.bayern.de/ba-data/Hilfe/legende_uraufnahme.pdf
- OSM (ODbL), Wikidata (CC0), and LoD2 will only be relevant in later stages.
  No Denkmal-Atlas source is used.

## Classification limitations

Classical CV uses overlap-aware tiles for local ink detection, then global
connected regions, line and red outline evidence, shape, color, hatching and
fine stipple. All classes are **candidates**, not validated ground truth. The
same historic feature can have very different shades across sheets. Buildings
can be omitted, falsely detected or merged. Meadow is a broad candidate
(open grassland, possibly pasture/marsh). Forest, bridge and courtyard require
stronger signature recognition and are not confidently assigned by this version.
Magenta denotes uncertainty. No historical registration correction, differences,
inpainting or 3D construction yet. Stage 4 is deferred pending review.

## MLX options for later

- FLUX.2 [klein] 4B: Apache 2.0 weights; mlx-community/flux2-klein-4b-4bit
  (~4.61 GB stored). MFLUX native MLX, use 512px overlapping tiles initially,
  --low-ram, VAE tiling and sequential model lifecycle. Unified-memory peak is
  larger than stored weights; 16 GB suitability is a candidate, not measured here.
  https://huggingface.co/black-forest-labs/FLUX.2-klein-4B
  https://huggingface.co/mlx-community/flux2-klein-4b-4bit
  https://github.com/mflux-community/mflux/blob/main/src/mflux/models/flux2/README.md
- FLUX.2 klein 9B: non-commercial license, not selected for Facidra.
- SAM 2.1 MLX: Apache 2.0 port/weights (available quantized). It can segment
  object shapes, but does not recognize historical cadastral semantic classes
  without additional guidance. Not installed or invoked here.
  https://github.com/avbiswas/sam2-mlx
  https://huggingface.co/avbiswas/sam2.1-hiera-large-mlx-16bit
- For stage 6, test actual mask-aware editing support; a reference-image edit
  alone is not inpainting. Composite only within the difference mask after
  inference (pixel-exact original outside), blend overlap within the mask,
  and verify untouched pixels by array equality. Only one model pipeline
  loaded at a time; weights fetched on first MLX run (not in this stage).

## Baden-Württemberg / Württemberg

The reconstruction dashboard now accepts Photon results in Bavaria and Baden-Württemberg.
For historical Württemberg/Hohenzollern, it obtains the LGL historical 1:2500 WMS,
LGL DOP20 and DGM1 WCS, keeping the same EPSG:25832 grid and existing publication flow.
Historical Baden is not covered by the 1:2500 service; an empty map is rejected rather
than using a modern map. The BW Gemini prompt uses monochrome geometry/symbols and
keeps the existing output palette; Bavaria uses its unchanged prompt. Today’s building
footprints for BW come from OSM instead of the Bavaria-only LoD2 endpoint.
