# Historical PBR textures

Optional seamless PNG images, preferably 512×512 or 1024×1024, placed in this folder:

| Filename | Material |
|---|---|
| roof-normal.png | Clay roof tile tangent-space normal map (OpenGL +Y) |
| roof-roughness.png | Clay roof tile roughness (grayscale) |
| roof-ao.png | Clay roof tile ambient occlusion (grayscale) |
| roof-color.png | Clay roof tile base color (estimated roofs only; aerial imagery is preserved) |
| plaster-normal.png | Lime plaster tangent-space normal map (OpenGL +Y) |
| plaster-roughness.png | Lime plaster roughness (grayscale) |
| plaster-ao.png | Lime plaster ambient occlusion (grayscale) |
| plaster-color.png | Lime plaster base color |

Only add maps you have. All maps are optional; missing maps use the existing procedural materials. Use the same alignment for maps of the same material; roof texture rows should run horizontally in the image. No baked directional shadows. The reconstruction viewer and streamed game tiles automatically use these filenames. Reload after uploading. 
