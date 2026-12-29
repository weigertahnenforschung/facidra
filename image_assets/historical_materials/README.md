# Historical PBR textures

Upload seamless PNG images here (512×512 or 1024×1024 recommended). All maps are optional.

| Prefix | Surface |
|---|---|
| plaster | Residential plaster walls, tinted with the existing building colours |
| economy-wall | Barn and other agricultural building exterior walls |
| historical-roof | Residential/historical roof surfaces, including measured roof geometry |
| economy-roof | Agricultural building roofs |
| roof | Legacy/general roof fallback when no dedicated roof material is provided |
| wood | Window frames, doors, roof trim, wooden bridge decks, sides and rails |

For each prefix use these suffixes: `-color.png` (base colour), `-normal.png` (OpenGL +Y), `-roughness.png` (grayscale), `-ao.png` (grayscale), `-height.png` (grayscale; relief shading, combined with the normal map if supplied).

Example: `economy-wall-color.png`, `historical-roof-normal.png`, `wood-ao.png`.

Use matching tile alignment across maps, with no baked directional lighting; roof tile rows should run horizontally in the image. When any custom map for a material family is present, the previous procedural maps for that family are removed; absent channels use neutral values. With no custom maps, the existing materials remain. Wall/wood colour maps are multiplied by stable individual tints. Reload after uploading.

## Window interiors

Optional non-seamless front-on portrait PNGs: `window-interior-1.png`, `window-interior-2.png`, `window-interior-3.png`. Use a straight view into a dark room with curtains, without frame or glass reflections; 256×384 or 512×768 recommended. The renderer adds the recessed opening, frame and glass separately. Missing images use procedural curtain textures.
