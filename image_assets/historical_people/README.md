# Historical character assets

Optional, automatically loaded from this folder:

- `male.glb` — rural man, around 1830
- `female.glb` — rural woman, around 1830

Self-contained glTF 2.0 binary (.glb), Y-up, +Z forward, feet at ground level, neutral standing pose. The renderer normalizes height. Prefer 2,000–5,000 triangles, one or two materials, embedded 512–1024 px PBR textures, and a simple skin. Name animation clips `Idle` and `Walk` (in-place, no root motion). No external texture files, no Draco/KTX compression required. Near-camera animated models are pooled (max. 14); procedural instances remain visible at distance and when no model is supplied. Use original or appropriately licensed assets.

Optional water asset: `../historical_materials/water-normal.png`, seamless 512–1024 px RGB tangent-space normal map (no painted highlights, shadows, or water colour). A procedural normal map is used if absent. Fields and grass use actual geometry near the camera and a matching distant terrain shader; no plant sprites necessary.
