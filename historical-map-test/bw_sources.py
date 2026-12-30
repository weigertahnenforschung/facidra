"""Open geodata from LGL Baden-Württemberg, on the same UTM grid as Bavaria."""
import hashlib, math
import xml.etree.ElementTree as ET
from urllib.parse import urlencode
import numpy as np
from PIL import Image
import io
import rasterio
from rasterio.warp import reproject, Resampling

BASE="https://owsproxy.lgl-bw.de/owsproxy"
HISTORY=BASE+"/ows/WMS_LGL-BW_HIST_FKWue_25_K"
DOP=BASE+"/ows/WMS_LGL-BW_ATKIS_DOP_20_C"
DGM=BASE+"/wcs/WCS_INSP_BW_Hoehe_Coverage_DGM1"
CRS="EPSG:25832"
LICENSE="Datenlizenz Deutschland – Namensnennung 2.0"
ATTR="LGL-BW ({}), Datenlizenz Deutschland – Namensnennung 2.0, www.lgl-bw.de"
from datetime import date

def attribution():
    return ATTR.format(date.today().year)

def key(url):
    return "bw/"+hashlib.sha256(url.encode()).hexdigest()

def layer_name(fetch,endpoint,history=False):
    """Discover the advertised named layer, not a guessed layer identifier."""
    url=endpoint+"?"+urlencode({"SERVICE":"WMS","REQUEST":"GetCapabilities","VERSION":"1.3.0"})
    root=ET.fromstring(fetch(url,key(url)+".xml"))
    for node in root.iter():node.tag=node.tag.rsplit("}",1)[-1]
    layers=[]
    for node in root.iter("Layer"):
        name=node.findtext("Name")
        if not name:continue
        title=(node.findtext("Title") or "").lower()
        desc=(name+" "+title).lower()
        score=0
        if history:
            score+=5*int("flurkarte" in desc or "fkwue" in desc)
            score+=3*int("2500" in desc.replace(" ","") or "1:2 500" in desc or "25_k" in desc)
            score-=10*int("rahmen" in desc or "gitter" in desc)
        else:
            score+=5*int("dop" in desc or "orthophot" in desc or "orthofot" in desc)
            score+=3*int("farbe" in desc or "rgb" in desc or "20_c" in desc)
            score-=10*int("grau" in desc or "infrarot" in desc or "cir" in desc or "übersicht" in desc)
        if not node.findall("Layer"):score+=1
        layers.append((score,name))
    if not layers:raise RuntimeError("LGL-BW WMS bietet keine Kartenebene an.")
    return max(layers)[1]

def map_image(fetch,endpoint,bbox,pixels,history=False):
    layer=layer_name(fetch,endpoint,history)
    west,south,east,north=bbox
    result=np.empty((pixels,pixels,3),np.uint8)
    urls=[]
    # Tile requests keep server-side image limits low and preserve the exact grid.
    step=1024
    for y in range(0,pixels,step):
        for x in range(0,pixels,step):
            x1,y1=min(x+step,pixels),min(y+step,pixels)
            bb=(west+(east-west)*x/pixels,north-(north-south)*y1/pixels,west+(east-west)*x1/pixels,north-(north-south)*y/pixels)
            params={"SERVICE":"WMS","VERSION":"1.3.0","REQUEST":"GetMap","LAYERS":layer,"STYLES":"","FORMAT":"image/png","TRANSPARENT":"TRUE","CRS":CRS,"BBOX":",".join(f"{v:.9f}" for v in bb),"WIDTH":x1-x,"HEIGHT":y1-y}
            url=endpoint+"?"+urlencode(params)
            raw=fetch(url,key(url)+".png")
            try:
                with Image.open(io.BytesIO(raw)) as im:
                    rgba=im.convert("RGBA")
                    if rgba.size!=(x1-x,y1-y):raise ValueError("unexpected WMS size")
                    bg=Image.new("RGBA",rgba.size,"white");bg.alpha_composite(rgba)
                    a=np.asarray(bg.convert("RGB"))
            except (OSError,ValueError) as exc:raise RuntimeError("LGL-BW lieferte kein gültiges Kartenbild.") from exc
            result[y:y1,x:x1]=a
            urls.append(url)
    # A missing historical sheet must not become a fabricated city.
    if history and (float(result.std())<2 or np.mean(result.min(axis=2)<180)<0.001):
        raise RuntimeError("Keine württembergische Urflurkarte für diesen Ausschnitt. Historisches Baden wird von der 1:2500-Karte nicht abgedeckt.")
    return result,{"layer":layer,"description":"Historische Flurkarte Württemberg 1:2500 (1818–1840, regional auch später)" if history else "DOP20 Baden-Württemberg","url":endpoint,"tile_count":len(urls),"attribution":attribution(),"license":LICENSE}

def elevation(fetch,bbox,grid,n):
    dest=np.full((n,n),np.nan,np.float32)
    urls=[]
    crs_uri="http://www.opengis.net/def/crs/EPSG/0/25832"
    west,south,east,north=bbox
    for e in range(math.floor(west/1000),math.floor(east/1000)+1):
        for y in range(math.floor(south/1000),math.floor(north/1000)+1):
            # One extra metre around the tile avoids interpolation gaps at edges.
            bounds=(e*1000-1,y*1000-1,e*1000+1001,y*1000+1001)
            params=[("SERVICE","WCS"),("VERSION","2.0.1"),("REQUEST","GetCoverage"),("coverageId","EL.ElevationGridCoverage"),("subset",f"N,{crs_uri}({bounds[1]},{bounds[3]})"),("subset",f"E,{crs_uri}({bounds[0]},{bounds[2]})"),("FORMAT","image/tiff")]
            url=DGM+"?"+urlencode(params)
            raw=fetch(url,key(url)+".tif");urls.append(url)
            with rasterio.MemoryFile(raw) as mem,mem.open() as ds:
                a=np.full((n,n),np.nan,np.float32)
                reproject(rasterio.band(ds,1),a,src_transform=ds.transform,src_crs=ds.crs or CRS,src_nodata=ds.nodata,dst_transform=grid,dst_crs=CRS,dst_nodata=np.nan,resampling=Resampling.bilinear)
                valid=np.isfinite(a)&(a>-100)&(a<1600)
                dest[valid]=a[valid]
    if not np.isfinite(dest).all():raise RuntimeError("LGL-BW DGM1 hat Datenlücken im Ausschnitt.")
    return dest,urls
