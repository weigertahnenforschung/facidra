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

For each prefix use these suffixes: `-color.png` (base colour), `-normal.png` (OpenGL +Y), `-roughness.png` (grayscale), `-ao.png` (grayscale), `-height.png` (grayscale, bump fallback when no normal map is supplied).

Example: `economy-wall-color.png`, `historical-roof-normal.png`, `wood-ao.png`.

Use matching tile alignment across maps, with no baked directional lighting; roof tile rows should run horizontally in the image. When any custom map for a material family is present, the previous procedural maps for that family are removed; absent channels use neutral values. With no custom maps, the existing materials remain. Wall/wood colour maps are multiplied by stable individual tints. Reload after uploading.
