"""Run after pipeline.py to verify real local artifacts, without redownloading."""
import json, unittest
import numpy as np
from PIL import Image
import rasterio
from rasterio.features import rasterize
from shapely.geometry import shape, mapping
from shapely import transform
from pipeline import OUT, N, GRID, CRS, PALETTE, XY, SIZE_M

class TestArtifacts(unittest.TestCase):
    def setUp(self):
        self.m=json.loads((OUT/"manifest.json").read_text())
    def test_alignment_and_palette(self):
        for name in ("historic.png","dop.png","terrain.png","mask.png"):
            with Image.open(OUT/name) as im:
                self.assertEqual(im.size,(N,N))
        with rasterio.open(OUT/"terrain.tif") as ds:
            self.assertEqual(ds.crs.to_string(),CRS)
            self.assertEqual(ds.transform,GRID)
            self.assertTrue(np.isfinite(ds.read(1)).all())
        with rasterio.open(OUT/"mask.tif") as ds:
            self.assertEqual(ds.transform,GRID)
            mask=ds.read(1)
        self.assertTrue(np.array_equal(PALETTE[mask],np.asarray(Image.open(OUT/"mask.png"))))
        self.assertEqual(sum(c["pixels"] for c in self.m["classes"]),N*N)
    def test_vectors(self):
        features=json.loads((OUT/"vectors.geojson").read_text())["features"]
        self.assertEqual(len(features),self.m["feature_count"])
        classes={c["class"]:c["id"] for c in self.m["classes"]}
        entries=[]
        total=0
        for f in features:
            p=shape(f["geometry"])
            self.assertTrue(p.is_valid)
            q=transform(p,XY.transform,interleaved=False)
            self.assertAlmostEqual(q.area,f["properties"]["area_m2"],delta=.02)
            total+=q.area
            entries.append((mapping(q),classes[f["properties"]["class"]]))
        self.assertAlmostEqual(total,SIZE_M**2,delta=1)
        recon=rasterize(entries,out_shape=(N,N),transform=GRID,fill=255,dtype="uint8")
        with rasterio.open(OUT/"mask.tif") as ds: mask=ds.read(1)
        self.assertTrue(np.array_equal(recon,mask),"GeoJSON roundtrip not pixel exact")
if __name__=="__main__": unittest.main()
