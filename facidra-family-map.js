/* Facidra family geography — open map tiles, public gazetteer and local inference. */
(() => {
    'use strict';
    const $ = id => document.getElementById(id);
    const workerMode=typeof document==='undefined';
    const scriptUrl=workerMode?'':document.currentScript?.src;
    const STYLES = {light:'https://tiles.openfreemap.org/styles/positron',dark:'https://tiles.openfreemap.org/styles/dark',color:'https://tiles.openfreemap.org/styles/liberty'};
    // Public satellite overview, supplemented by open, detailed Bavarian aerial imagery.
    const SATELLITE_ATTRIBUTION='Imagery: NASA GIBS / Blue Marble · © Bayerische Vermessungsverwaltung (CC BY 4.0)';
    STYLES.satellite={version:8,name:'Satellite and aerial imagery',glyphs:'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf',sources:{
        'facidra-satellite':{type:'raster',tiles:['https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/BlueMarble_ShadedRelief_Bathymetry/default/default/GoogleMapsCompatible_Level8/{z}/{y}/{x}.jpeg'],tileSize:256,maxzoom:8,attribution:'Imagery: <a href="https://earthdata.nasa.gov/eosdis/science-system-description/eosdis-components/gibs">NASA GIBS / Blue Marble</a>'},
        'facidra-bavaria-aerial':{type:'raster',tiles:['https://geoservices.bayern.de/od/wms/dop/v1/dop20?SERVICE=WMS&VERSION=1.1.1&REQUEST=GetMap&LAYERS=by_dop20c&STYLES=&FORMAT=image/png&TRANSPARENT=TRUE&SRS=EPSG:3857&BBOX={bbox-epsg-3857}&WIDTH=256&HEIGHT=256'],tileSize:256,minzoom:9,maxzoom:19,bounds:[8.9,47.2,13.9,50.6],attribution:'© <a href="https://geodatenonline.bayern.de/geodatenonline/seiten/wms_dop20cm">Bayerische Vermessungsverwaltung</a> · <a href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a>'}
    },layers:[{id:'satellite-background',type:'background',paint:{'background-color':'#263a43'}},{id:'satellite-imagery',type:'raster',source:'facidra-satellite'},{id:'bavaria-aerial',type:'raster',source:'facidra-bavaria-aerial',minzoom:9}]};
    const PLACE_TERRAIN_SOURCE='facidra-place-terrain';
    const PLACE_TERRAIN_EXAGGERATION=1.8;
    function mapStyle(key){
        if(key==='hybrid'){
            const style=structuredClone(STYLES.satellite);style.name='Satellite, 3D terrain and buildings';
            style.sources.openfreemap={type:'vector',url:'https://tiles.openfreemap.org/planet',attribution:'© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a> · OpenFreeMap'};
            style.sources[PLACE_TERRAIN_SOURCE]={type:'raster-dem',tiles:['https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png'],encoding:'terrarium',tileSize:256,maxzoom:14,attribution:'Elevation: <a href="https://registry.opendata.aws/terrain-tiles/">Mapzen Terrain Tiles / AWS Open Data</a> · <a href="https://github.com/tilezen/joerd/blob/master/docs/attribution.md">Data sources</a>'};
            style.terrain={source:PLACE_TERRAIN_SOURCE,exaggeration:PLACE_TERRAIN_EXAGGERATION};
            return style;
        }
        const style=STYLES[key]||STYLES.light;return typeof style==='string'?style:structuredClone(style);
    }
    const hybridFacadeColors=['#c7beb0','#c1c2bb','#d8cdbb','#a9aca5','#c6b7a4','#b9aaa1','#d1d0c8','#afb6b7'];
    const placeBuildingHeight=['max',3,['to-number',['coalesce',['get','render_height'],6],6]];
    const placeBuildingBase=['min',placeBuildingHeight,['max',0,['to-number',['coalesce',['get','render_min_height'],0],0]]];
    const visibleBuildingPart=['!', ['in',['to-string',['get','hide_3d']],['literal',['true','1']]]];
    function facadeColorExpression(){
        // Native vector feature IDs are stable across tile boundaries. No second extrusion
        // or per-camera geometry rebuild is needed, so walls share a single depth surface.
        const fallback=['+',['*',37,placeBuildingHeight],['*',13,placeBuildingBase]];
        const seed=['abs',['floor',['to-number',['coalesce',['id'],['get','osm_id'],fallback],0]]];
        return ['match',['%',seed,hybridFacadeColors.length],...hybridFacadeColors.flatMap((color,index)=>[index,color]),hybridFacadeColors[0]];
    }
    function addPlaceBuildings(map){
        if(map.getLayer('facidra-place-buildings'))return;
        const style=map.getStyle(),layers=style.layers||[];
        if(layers.some(l=>l.type==='fill-extrusion'&&l['source-layer']==='building'))return;
        const building=layers.find(l=>l['source-layer']==='building'),source=building?.source||Object.keys(style.sources||{}).find(k=>style.sources[k].type==='vector'&&k==='openfreemap');
        if(!source)return;
        const before=layers.find(l=>l.type==='symbol'&&l.layout?.['text-field'])?.id;
        const hybrid=!!map.getSource('facidra-satellite');
        map.addLayer({id:'facidra-place-buildings',source,'source-layer':'building',type:'fill-extrusion',minzoom:14.5,
            ...(hybrid?{filter:visibleBuildingPart}:{}),paint:{
            'fill-extrusion-color':hybrid?facadeColorExpression():'#c6c1b6',
            'fill-extrusion-vertical-gradient':!hybrid,
            'fill-extrusion-height':placeBuildingHeight,'fill-extrusion-base':placeBuildingBase,
            'fill-extrusion-opacity':hybrid?1:0.92
        }},before);
    }
    // Roofs use the same georeferenced orthophoto as the base map. The vector
    // building layer supplies footprint and height; only the roof gets imagery.
    // Flat neutral facades and untextured roofs remain a useful fallback.
    const hybridRoofImages=new Map();
    let hybridEarcutPromise=null;
    function prepareHybridRoofs(candidate,radiusM=700){
        if(!candidate||!Number.isFinite(candidate.lon)||!Number.isFinite(candidate.lat)||candidate.lon<8.9||candidate.lon>13.9||candidate.lat<47.2||candidate.lat>50.6)return null;
        const lon=Math.round(candidate.lon*10000)/10000,latitude=Math.round(candidate.lat*10000)/10000;
        const key=lon+','+latitude+','+radiusM;
        if(hybridRoofImages.has(key)){const cached=hybridRoofImages.get(key);hybridRoofImages.delete(key);hybridRoofImages.set(key,cached);return cached;}
        const world=40075016.68557849,lat=latitude*Math.PI/180;
        const x=(lon+180)/360,y=(1-Math.log(Math.tan(Math.PI/4+lat/2))/Math.PI)/2;
        const radius=radiusM/(world*Math.cos(lat)),minX=x-radius,maxX=x+radius,minY=y-radius,maxY=y+radius;
        const bbox=[(minX-.5)*world,(.5-maxY)*world,(maxX-.5)*world,(.5-minY)*world];
        const entry={minX,maxX,minY,maxY,lon,lat:latitude,radiusM};
        // Begin the orthophoto and triangulator requests before the map style loads.
        entry.imagePromise=new Promise(resolve=>{
            const image=new Image();image.crossOrigin='anonymous';image.decoding='async';
            image.onload=()=>resolve(image);
            image.onerror=()=>{if(hybridRoofImages.get(key)===entry)hybridRoofImages.delete(key);resolve(null);};
            const params=new URLSearchParams({SERVICE:'WMS',VERSION:'1.1.1',REQUEST:'GetMap',LAYERS:'by_dop20c',STYLES:'',FORMAT:'image/png',TRANSPARENT:'TRUE',SRS:'EPSG:3857',BBOX:bbox.join(','),WIDTH:'1536',HEIGHT:'1536'});
            image.src='https://geoservices.bayern.de/od/wms/dop/v1/dop20?'+params;
        });
        if(!hybridEarcutPromise)hybridEarcutPromise=import('https://cdn.jsdelivr.net/npm/earcut@3.0.2/+esm').then(mod=>mod.default).catch(e=>{hybridEarcutPromise=null;console.warn('Roof triangulation unavailable',e);return null;});
        entry.triangulatePromise=hybridEarcutPromise;
        hybridRoofImages.set(key,entry);
        while(hybridRoofImages.size>3)hybridRoofImages.delete(hybridRoofImages.keys().next().value);
        return entry;
    }
    function addHybridRoofs(map,candidate){
        const layerId='facidra-hybrid-roofs',source='openfreemap';
        if(map.getLayer(layerId)||!map.getSource(source)||!map.getSource('facidra-bavaria-aerial'))return;
        const initial=prepareHybridRoofs(candidate),MC=window.maplibregl.MercatorCoordinate;
        let prepared=null,requested=null,origin=MC.fromLngLat([candidate.lon,candidate.lat]),requestVersion=0;
        let disposed=false,program=null,buffer=null,vao=null,texture=null,vertices=0,triangulate=null,imageReady=false,buildTimer=0,locations=null,glRef=null;
        function queueBuild(){if(disposed||!triangulate||buildTimer)return;buildTimer=setTimeout(()=>{buildTimer=0;build();},vertices?85:0);}
        function build(){
            if(disposed||!program||!buffer||!prepared||!map.getSource(source))return;
            const {minX,maxX,minY,maxY}=prepared;
            try{
                const features=map.querySourceFeatures(source,{sourceLayer:'building'}),data=[],seen=new Set();
                for(const feature of features){
                    if(data.length>900000)break;
                    const props=feature.properties||{};
                    if(['true','1'].includes(String(props.hide_3d)))continue;
                    const geometry=feature.geometry,polygons=geometry?.type==='Polygon'?[geometry.coordinates]:geometry?.type==='MultiPolygon'?geometry.coordinates:[];
                    const h=Number(props.render_height??6),height=Math.max(3,Number.isFinite(h)?h:6);
                    for(const polygon of polygons){
                        const flat=[],holes=[],points=[];let validPolygon=true;
                        for(const ring of polygon){
                            if(ring.length<4)continue;
                            if(points.length)holes.push(points.length);
                            for(const ll of ring.slice(0,-1)){
                                const p=MC.fromLngLat(ll);
                                if(p.x<minX||p.x>maxX||p.y<minY||p.y>maxY){validPolygon=false;break;}
                                flat.push(p.x-origin.x,p.y-origin.y);points.push([p.x-origin.x,p.y-origin.y,0,(p.x-minX)/(maxX-minX),(p.y-minY)/(maxY-minY)]);
                            }
                            if(!validPolygon)break;
                        }
                        if(!validPolygon||points.length<3)continue;
                        const mask=map.__facidraHistoricalBounds;
                        if(mask){const xs=points.map(p=>p[0]+origin.x),ys=points.map(p=>p[1]+origin.y);if(Math.max(...xs)>=mask.minX&&Math.min(...xs)<=mask.maxX&&Math.max(...ys)>=mask.minY&&Math.min(...ys)<=mask.maxY)continue;}
                        const signature=JSON.stringify([height,flat]);if(seen.has(signature))continue;seen.add(signature);
                        // MapLibre 5.6 places the native extrusion ceiling above the mean of
                        // its polygon vertices. Use the same centroid and exaggerated DEM height.
                        let cx=0,cy=0;for(const p of points){cx+=p[0]+origin.x;cy+=p[1]+origin.y;}cx/=points.length;cy/=points.length;
                        const centroid=new MC(cx,cy,0).toLngLat();
                        const terrainEnabled=!!map.getTerrain?.();
                        const ground=terrainEnabled?(typeof map.queryTerrainElevation==='function'?map.queryTerrainElevation(centroid):map.terrain?.getElevationForLngLatZoom?.(centroid,map.transform?.tileZoom??Math.floor(map.getZoom()))):0;
                        if(terrainEnabled&&!Number.isFinite(ground))continue;
                        // A small vertical bias keeps the textured roof above the native cap,
                        // without drawing another wall or a visible outline.
                        const z=MC.fromLngLat(centroid,height+(ground||0)+0.35).z;
                        for(const p of points)p[2]=z;
                        const triangles=triangulate(flat,holes,2);for(const index of triangles)data.push(...points[index]);
                    }
                }
                const gl=glRef;gl.bindBuffer(gl.ARRAY_BUFFER,buffer);gl.bufferData(gl.ARRAY_BUFFER,new Float32Array(data),gl.STATIC_DRAW);gl.bindBuffer(gl.ARRAY_BUFFER,null);const old=vertices;vertices=data.length/5;if(vertices||old)map.triggerRepaint();
            }catch(error){console.warn('Hybrid roof mesh unavailable',error);}
        }
        const onSource=e=>{if(e.sourceId===source||e.sourceId===PLACE_TERRAIN_SOURCE)queueBuild();};
        const onIdle=()=>{if(!vertices&&imageReady)queueBuild();};
        const onHistoric=()=>{if(imageReady&&triangulate)build();};
        function requestPatch(entry){
            if(!entry||entry===requested||disposed)return;
            requested=entry;const version=++requestVersion;
            Promise.all([entry.imagePromise,entry.triangulatePromise]).then(([image,fn])=>{
                if(disposed||version!==requestVersion)return;
                if(!image||!fn){requested=null;return;}
                try{const gl=glRef;gl.bindTexture(gl.TEXTURE_2D,texture);gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL,false);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.LINEAR);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,image);gl.bindTexture(gl.TEXTURE_2D,null);
                    prepared=entry;origin=MC.fromLngLat([entry.lon,entry.lat]);triangulate=fn;vertices=0;build();imageReady=true;map.triggerRepaint();
                }catch(e){requested=null;console.warn('Roof imagery unavailable',e);}
            });
        }
        let lastCamera=null,patchTimer=0;
        function updatePatch(){
            patchTimer=0;if(disposed||map.getZoom()<14.5)return;
            const c=map.getCenter(),z=map.getZoom(),p=MC.fromLngLat(c);
            const radius=z>=16?700:z>=15.2?1400:2800;
            const current=requested||prepared;
            if(current&&current.radiusM>=radius&&current.radiusM<radius*4){
                const margin=(current.maxX-current.minX)*.22;
                if(p.x>current.minX+margin&&p.x<current.maxX-margin&&p.y>current.minY+margin&&p.y<current.maxY-margin)return;
            }
            requestPatch(prepareHybridRoofs({lon:c.lng,lat:c.lat},radius));
        }
        function onMove(){
            const c=map.getCenter(),z=map.getZoom();
            if(lastCamera&&Math.abs(c.lng-lastCamera.lng)<.0005&&Math.abs(c.lat-lastCamera.lat)<.0005&&Math.abs(z-lastCamera.z)<.1)return;
            lastCamera={lng:c.lng,lat:c.lat,z};
            clearTimeout(patchTimer);patchTimer=setTimeout(updatePatch,120);queueBuild();
        }
        map.addLayer({id:layerId,type:'custom',renderingMode:'3d',
            onAdd(_map,gl){
                glRef=gl;
                const shader=(type,code)=>{const sh=gl.createShader(type);gl.shaderSource(sh,code);gl.compileShader(sh);if(!gl.getShaderParameter(sh,gl.COMPILE_STATUS)){const msg=gl.getShaderInfoLog(sh);gl.deleteShader(sh);throw Error(msg);}return sh;};
                const v=shader(gl.VERTEX_SHADER,'#version 300 es\nprecision highp float; in vec3 a_pos; in vec2 a_uv; uniform mat4 u_matrix; out vec2 v_uv; void main(){v_uv=a_uv;gl_Position=u_matrix*vec4(a_pos,1.0);}');
                const f=shader(gl.FRAGMENT_SHADER,'#version 300 es\nprecision mediump float; in vec2 v_uv; uniform sampler2D u_image; out vec4 color; void main(){vec4 c=texture(u_image,v_uv);if(c.a<0.5)discard;color=vec4(c.rgb,1.0);}');
                program=gl.createProgram();gl.attachShader(program,v);gl.attachShader(program,f);gl.linkProgram(program);gl.deleteShader(v);gl.deleteShader(f);if(!gl.getProgramParameter(program,gl.LINK_STATUS))throw Error(gl.getProgramInfoLog(program));
                buffer=gl.createBuffer();vao=gl.createVertexArray();texture=gl.createTexture();
                locations={pos:gl.getAttribLocation(program,'a_pos'),uv:gl.getAttribLocation(program,'a_uv'),matrix:gl.getUniformLocation(program,'u_matrix'),image:gl.getUniformLocation(program,'u_image')};
                gl.bindVertexArray(vao);gl.bindBuffer(gl.ARRAY_BUFFER,buffer);gl.enableVertexAttribArray(locations.pos);gl.vertexAttribPointer(locations.pos,3,gl.FLOAT,false,20,0);gl.enableVertexAttribArray(locations.uv);gl.vertexAttribPointer(locations.uv,2,gl.FLOAT,false,20,12);gl.bindVertexArray(null);gl.bindBuffer(gl.ARRAY_BUFFER,null);
                requestPatch(initial);
                map.on('sourcedata',onSource);map.on('facidra-historical-bounds',onHistoric);map.on('idle',onIdle);map.on('moveend',onMove);onMove();
            },
            render(gl,args){
                if(disposed||!imageReady||!vertices||!program||map.getZoom()<14.5)return;
                const m=args?.defaultProjectionData?.mainMatrix||args;if(!m||m.length!==16)return;
                const matrix=new Float32Array(m);
                for(let row=0;row<4;row++)matrix[12+row]=m[row]*origin.x+m[4+row]*origin.y+m[12+row];
                gl.useProgram(program);gl.bindVertexArray(vao);gl.uniformMatrix4fv(locations.matrix,false,matrix);
                gl.activeTexture(gl.TEXTURE0);gl.bindTexture(gl.TEXTURE_2D,texture);gl.uniform1i(locations.image,0);gl.disable(gl.CULL_FACE);const offsetEnabled=gl.isEnabled(gl.POLYGON_OFFSET_FILL),oldFactor=gl.getParameter(gl.POLYGON_OFFSET_FACTOR),oldUnits=gl.getParameter(gl.POLYGON_OFFSET_UNITS);gl.enable(gl.POLYGON_OFFSET_FILL);gl.polygonOffset(-1,-2);gl.drawArrays(gl.TRIANGLES,0,vertices);gl.polygonOffset(oldFactor,oldUnits);if(!offsetEnabled)gl.disable(gl.POLYGON_OFFSET_FILL);
                gl.bindTexture(gl.TEXTURE_2D,null);gl.bindVertexArray(null);
            },
            onRemove(_map,gl){disposed=true;clearTimeout(buildTimer);clearTimeout(patchTimer);map.off('sourcedata',onSource);map.off('facidra-historical-bounds',onHistoric);map.off('idle',onIdle);map.off('moveend',onMove);if(buffer)gl.deleteBuffer(buffer);if(vao)gl.deleteVertexArray(vao);if(texture)gl.deleteTexture(texture);if(program)gl.deleteProgram(program);}
        });
    }
    const CACHE_KEY = 'facidra-place-candidates-v1';
    const norm = s => String(s||'').normalize('NFD').replace(/\p{M}/gu,'').toLowerCase().replace(/ß/g,'ss').replace(/[^\p{L}\p{N}]+/gu,' ').trim();
    const id = v => String(v);
    const valid = c => c && Number.isFinite(c.lon) && Number.isFinite(c.lat) && Math.abs(c.lon)<=180 && Math.abs(c.lat)<=85;
    const placeType=c=>c?.placeType||'';
    const label = c => [c.name,c.admin,c.region,c.country].filter((v,i,a)=>v&&a.indexOf(v)===i).join(', ');
    const km = (a,b) => {
        const rad = Math.PI/180, dLat=(a.lat-b.lat)*rad, dLon=(a.lon-b.lon)*rad;
        const h=Math.sin(dLat/2)**2+Math.cos(a.lat*rad)*Math.cos(b.lat*rad)*Math.sin(dLon/2)**2;
        return 12742*Math.asin(Math.sqrt(Math.min(1,h)));
    };
    const street = /(?:\b(?:street|road|avenue|lane|rue|strasse|straße|str\.?|housenumber|hausnummer|house|apartment)\b|[\p{L}]+(?:straße|strasse|str\.|gasse|weg|allee)\b)/iu;
    // A county, historic district or government region is not the town
    // of the same name. Municipalities and inhabited districts are not
    // automatically excluded, because they may be valid residential places.
    const administrativePrefix=/^(?:(?:ehemaliger|historischer|historical|former)\s+)?(?:landkreis|regierungsbezirk|verwaltungsbezirk|oberamt|bezirksamt|kreis|county|administrative district|rural district|government district|district)\b/i;
    function isAdministrative(c){
        const type=norm(c?.placeType),name=norm(c?.name);
        if(administrativePrefix.test(name))return true;
        if(/\b(?:county seat|kreisstadt|kreisfreie stadt|city district|urban district|ortsteil)\b/.test(type))return false;
        return /\b(?:landkreis|regierungsbezirk|verwaltungsbezirk|bezirksamt|oberamt|county|administrative district|rural district|government district|administrative region|historischer kreis|historical district)\b/.test(type)||/^(?:kreis|district)(?:$| in | of )/.test(type);
    }
    // Expand dotted geographical connectors without dropping the distinguishing suffix.
    function expandPlaceAbbreviations(value){
        return String(value||'').replace(/\ba\s*\.\s*d\s*\.\s*/gi,'an der ').replace(/\bi\s*\.\s*d\s*\.\s*/gi,'in der ').replace(/\ba\s*\.\s*(?=\p{L})/giu,'am ').replace(/\bb\s*\.\s*(?=\p{L})/giu,'bei ').replace(/\bi\s*\.\s*(?=\p{L})/giu,'in ');
    }
    const placeForms=value=>{const full=expandPlaceAbbreviations(value);return [...new Set([value,full,full.replace(/\b(an der|in der|am|bei|in)\s+/gi,(_,w)=>({'an der':'a.d.','in der':'i.d.',am:'a.',bei:'b.',in:'i.'}[w.toLowerCase()])),full.replace(/\b(an der|in der|am|bei|in)\s+/gi,(_,w)=>({'an der':'a. d. ','in der':'i. d. ',am:'a. ',bei:'b. ',in:'i. '}[w.toLowerCase()]))])];};
    const canonicalPlace=value=>norm(expandPlaceAbbreviations(value)).replace(/\b(a d|i d|a|b|i)\s+(?=\p{L})/gu,(_,w)=>({'a d':'an der','i d':'in der',a:'am',b:'bei',i:'in'}[w])+' ');
    const exactPlaceName=(c,base)=>[c.name,...(c.aliases||[])].some(n=>canonicalPlace(n)===canonicalPlace(base));
    const nonSettlement=c=>/\b(?:flugplatz|flughafen|airport|airfield|military base|truppenübungsplatz|military training area|bahnhof|railway station)\b/i.test([c.name,c.placeType].join(' '));
    const sourceAgreement=c=>new Set((c.sources||[]).map(s=>s.name).filter(Boolean)).size>=2;
    function parsePlace(value) {
        const clean = String(value||'').replace(/\?/g,'').replace(/\([^)]*(?:haus|house|nr\.?|nummer|street|straße|\d)[^)]*\)/gi,' ')
            .replace(/[\r\n]+/g,',').trim();
        if (!clean || /^(?:unknown|unbekannt|n\/a|not specified|[-?]+)$/i.test(clean)) return null;
        const segments=clean.split(/[,;|]/).map(s=>s.replace(/[\s·•.:;()]+$/u,'').trim()).filter(s=>norm(s));
        const administrative=administrativePrefix.test(norm(segments[0]));
        const stripped=[];
        for (let part of segments) {
            part=part.replace(/^\s*\d{4,6}\s+/,'').replace(/\s+(?:(?:haus\s*)?(?:nummer|nr\.?|no\.?)|h\s*\.?\s*s\s*\.?\s*(?:nr\.?|nummer)?|h\s*\.?\s*n\s*\.?\s*r?\.?|nro\.?|#|house\s*no\.?)?\s*\d+[a-z]?(?:\s*[/.-]\s*\d+)?\s*$/i,'').trim();
            if (!part||/^\d+$/.test(part)||/^(?:nr\.?|no\.?|hausnummer|nummer|haus\s*nr\.?|hs\.?|hn\.?|hnr\.?)\b/i.test(part)) continue;
            const m=street.exec(part);
            if(m) {
                // In "Town Mainstraße 2" retain Town; standalone street fields are dropped.
                part=part.slice(0,m.index).trim().replace(/\s+(?:am|an der|in der|auf der)$/i,'');
                if(!part)continue;
            }
            if(/\d/.test(part))continue;
            stripped.push(part.replace(/^(?:Bezirk|Landkreis|Kreis|district|county|province|state)\s+/i,'').trim());
        }
        if(!stripped.length)return null;
        const main=stripped[0].replace(/[().]+$/g,'').trim();
        if(!main||main.length>100)return null;
        const suffix=main.match(/^(.+?)\s+(?:bei|near|b\.)\s+(.+)$/i);
        const names=[...placeForms(main),...(suffix?[suffix[1]]:[]),...(administrative&&segments[0]!==main?[segments[0]]:[])];
        return {main,administrative,names:[...new Set(names)],qualifiers:[...stripped.slice(1),...(suffix?[suffix[2]]:[])],query:main};
    }
    function familyGraph(people,root) {
        const graph=new Map(people.map(p=>[id(p.id),[]])), byId=new Map(people.map(p=>[id(p.id),p]));
        function edge(a,b,delta,weight) {
            a=id(a);b=id(b);
            if(a===b||!graph.has(a)||!graph.has(b))return;
            if(!graph.get(a).some(x=>x.to===b&&x.delta===delta))graph.get(a).push({to:b,delta,weight});
            if(!graph.get(b).some(x=>x.to===a&&x.delta===-delta))graph.get(b).push({to:a,delta:-delta,weight});
        }
        for(const p of people){
            for(const parent of [p.fatherId,p.motherId])if(parent!=null)edge(p.id,parent,1,1);
            for(const sib of p.siblingIds||[])edge(p.id,sib,0,1.1);
            for(const partner of p.spouseIds||[])edge(p.id,partner,0,.8);
            if(p.fatherId!=null&&p.motherId!=null)edge(p.fatherId,p.motherId,0,.8);
        }
        const generation=new Map();
        const rootKey=id(root);
        if(graph.has(rootKey)) {
            generation.set(rootKey,0);
            // Direct ancestry/descendancy takes precedence over collateral paths.
            for(const sign of [1,-1]){
                const q=[rootKey],seen=new Set(q);
                for(let i=0;i<q.length;i++)for(const e of graph.get(q[i])||[]){
                    if(e.delta!==sign||seen.has(e.to))continue;
                    seen.add(e.to);q.push(e.to);
                    if(!generation.has(e.to))generation.set(e.to,generation.get(q[i])+sign);
                }
            }
            const queue=[rootKey,...[...generation.keys()].filter(k=>k!==rootKey).sort((a,b)=>Math.abs(generation.get(a))-Math.abs(generation.get(b)))];
            for(let i=0;i<queue.length;i++)for(const e of graph.get(queue[i])||[]){
                if(generation.has(e.to))continue;
                generation.set(e.to,generation.get(queue[i])+e.delta);queue.push(e.to);
            }
        }
        return {graph,byId,generation};
    }
    function loadCache(){
        try{const c=JSON.parse(localStorage.getItem(CACHE_KEY)||'{}');return new Map(Object.entries(c).filter(([,v])=>v?.time>Date.now()-30*864e5&&Array.isArray(v.items)));}catch{return new Map();}
    }
    const cache=workerMode?new Map():loadCache();
    let cacheDb=null,cacheTimer=0,cacheLoaded=workerMode;
    const dirtyCache=new Map();
    function flushCache(){
        clearTimeout(cacheTimer);cacheTimer=0;
        if(!dirtyCache.size)return;
        if(cacheDb){
            try{
                const changes=new Map(dirtyCache);
                const tx=cacheDb.transaction('places','readwrite'),store=tx.objectStore('places');
                for(const [key,value] of changes)value?store.put({key,...value}):store.delete(key);
                dirtyCache.clear();
                tx.oncomplete=()=>{try{localStorage.removeItem(CACHE_KEY);}catch{}};
                tx.onabort=()=>{for(const [k,v] of changes)if(!dirtyCache.has(k))dirtyCache.set(k,v);cacheDb=null;scheduleCache();};
                return;
            }catch{cacheDb=null;}
        }
        try{
            const entries=[...cache].reverse(),saved={};let size=0;
            for(const [key,value] of entries){const n=JSON.stringify(value).length+key.length;if(size+n>1800000)continue;size+=n;saved[key]=value;}
            localStorage.setItem(CACHE_KEY,JSON.stringify(saved));
            dirtyCache.clear();
        }catch{}
    }
    function scheduleCache(){
        if(!workerMode&&!cacheTimer)cacheTimer=setTimeout(flushCache,2000);
    }
    const cacheReady=workerMode?Promise.resolve():new Promise(resolve=>{
        const finish=()=>{cacheLoaded=true;resolve();};
        try{
            const request=indexedDB.open('facidra-map-cache',1);
            request.onupgradeneeded=()=>request.result.createObjectStore('places',{keyPath:'key'});
            request.onerror=request.onblocked=finish;
            request.onsuccess=()=>{
                if(cacheLoaded){request.result.close();return;}
                cacheDb=request.result;
                const read=cacheDb.transaction('places','readonly').objectStore('places').getAll();
                read.onerror=()=>{cacheDb=null;finish();};
                read.onsuccess=()=>{
                    const cutoff=Date.now()-30*864e5;
                    const legacy=new Map(cache);
                    for(const {key,time,items} of read.result){if(time>cutoff&&Array.isArray(items)){cache.set(key,{time,items});legacy.delete(key);}else dirtyCache.set(key,null);}
                    for(const [k,v] of legacy)dirtyCache.set(k,v);
                    if(dirtyCache.size)scheduleCache();
                    finish();
                };
            };
        }catch{finish();}
    });
    if(!workerMode)window.addEventListener('pagehide',flushCache);
    function cacheSet(key,items){
        cache.delete(key);const value={time:Date.now(),items};cache.set(key,value);
        dirtyCache.set(key,value);scheduleCache();
    }
    function cacheDelete(key){cache.delete(key);dirtyCache.set(key,null);scheduleCache();}
    const readCache=name=>cache.get(norm(name))?.items;
    const readGov=name=>cache.get('gov:'+norm(name))?.items;
    const MEYERS='https://www.meyersgaz.org/place/';
    const meyersSource=ref=>({name:'Meyers Gazetteer (historical reference)',url:MEYERS+encodeURIComponent(ref)});
    function meyersId(value){return String(value||'').trim().match(/^(?:https?:\/\/(?:www\.)?meyersgaz\.org\/place\/)?(\d{7,10})(?:[?#].*)?$/i)?.[1]||null;}
    function govMeyersIds(o){return [...new Set((o.externalReference||[]).map(r=>String(r.value||'').match(/^meyersgaz:(\d+)$/i)?.[1]).filter(Boolean))];}
    // A documented historical location from the Bavarian regional gazetteer.
    // Other historical names are searched dynamically via GOV, not hardcoded.
    const regionalHistoricalPlaces=[{
        key:'bavaria:y0wv5',name:'Christlmühle',admin:'Hohenfels',region:'Oberpfalz, Neumarkt in der Oberpfalz',country:'Germany',
        lon:11.85506,lat:49.20025,source:'Historische Ortsnamen – Oberpfalz',sourceUrl:'https://geschichte-bayerns.de/ortsnamen/artikel/y0wv5?lang=de',
        historical:true,placeType:'Historical mill',aliases:['Christlmühle','Christlmuhl','Chrislmühl','Kristlmühl']
    },{
        key:'meyers:20144037',name:'Markhof',admin:'Schmidmühlen, Höchensee, Burglengenfeld',region:'Oberpfalz, Bayern',country:'Germany',
        lon:11.9371,lat:49.2772,historical:true,approximate:true,placeType:'Einöde',aliases:['Markhof'],meyersIds:['20144037'],
        source:'Meyers Gazetteer (historical reference)',sourceUrl:MEYERS+'20144037',sources:[meyersSource('20144037'),
            {name:'Markt Schmidmühlen (locality type)',url:'https://www.schmidmuehlen.de/gemeinde-wirtschaft/kurzportrait/ortsteile-ortsplan'},
            {name:'Höchensee (historical municipality)',url:'https://de.wikipedia.org/wiki/H%C3%B6chensee'},
            {name:'Falling Rain (approximate coordinates)',url:'https://www.fallingrain.com/world/GM/02/Markhof.html'}]
    }];
    const regionalMatches=name=>regionalHistoricalPlaces.filter(c=>c.aliases.some(a=>norm(a)===norm(name))).map(c=>({...c,matched:name}));
    function historicalYear(value){
        if(!value)return null;
        if(Number.isFinite(Number(value.jd)))return new Date((Number(value.jd)-2440588)*86400000).getUTCFullYear();
        return null;
    }
    function govNamePeriod(entry){
        return {
            value:entry.value,
            from:entry.year??entry.beginYear??historicalYear(entry.timespan?.begin),
            to:entry.year??entry.endYear??historicalYear(entry.timespan?.end)
        };
    }
    // CompGen's historical gazetteer includes mills, hamlets, abandoned villages
    // and historical names. Keep its attribution and licence with each candidate.
    const GOV='https://gov.genealogy.net/api/';
    const GOV_TYPES='8,17,18,21,24,51,54,55,64,65,66,67,68,69,85,87,90,93,95,102';
    let govLast=0,govRetryAt=0;
    async function govRequest(endpoint,params,signal,{single=false}={}){
        if(Date.now()<govRetryAt)throw Error('Historical gazetteer temporarily unavailable.');
        const wait=Math.max(0,1100-(Date.now()-govLast));
        if(wait)await new Promise(resolve=>setTimeout(resolve,wait));
        if(signal?.aborted)throw new DOMException('Aborted','AbortError');
        govLast=Date.now();
        const url=new URL(endpoint,GOV);
        Object.entries(params).forEach(([k,v])=>url.searchParams.set(k,v));
        const ctl=new AbortController(),abort=()=>ctl.abort();
        signal?.addEventListener('abort',abort,{once:true});
        const timer=setTimeout(abort,12000);
        try{
            const response=await fetch(url,{signal:ctl.signal,credentials:'omit',headers:{Accept:'application/json'}});
            if(single&&response.status===404)return [];
            if(!response.ok)throw Error('Historical gazetteer temporarily unavailable.');
            const data=await response.json();
            if(single&&data?.id)return [data];
            if(!Array.isArray(data))throw Error('Unexpected historical gazetteer response.');
            return data;
        }catch(error){
            if(!signal?.aborted){govRetryAt=Date.now()+60000;throw Error('Historical GOV search unavailable. Retry later.');}
            throw error;
        }finally{clearTimeout(timer);signal?.removeEventListener('abort',abort);}
    }
    function govCandidates(rows,query,relatedTo=''){
        return rows.filter(o=>o&&!o.deprecated&&o.position&&o.position.lon!=null&&o.position.lat!=null).map(o=>{
            const names=Array.isArray(o.name)?o.name.filter(n=>n.value):[];
            const exact=names.find(n=>norm(n.value)===norm(query));
            const chosen=exact||names.find(n=>n.lang==='deu')||names[0];
            const refs=[...(o.partOf||[]),...(o.locatedIn||[])].map(v=>v.ref).filter(Boolean);
            const meyersIds=govMeyersIds(o),govUrl='https://gov.genealogy.net/item/show/'+encodeURIComponent(o.id);
            const types={'51':'City','55':'Village','67':'Einöde','87':'Mill','90':'Abandoned settlement'};
            return {
                key:'gov:'+o.id,govId:o.id,lon:Number(o.position.lon),lat:Number(o.position.lat),
                name:chosen?.value||query,matched:query,admin:relatedTo,region:'',country:'',
                parentRefs:refs,aliases:names.map(n=>n.value),namePeriods:names.map(govNamePeriod),
                source:'Geschichtliches Ortsverzeichnis (GOV)',sourceUrl:govUrl,
                sources:[{name:'Geschichtliches Ortsverzeichnis (GOV)',url:govUrl,license:'CC BY-SA 4.0'},...meyersIds.map(meyersSource)],meyersIds,
                placeType:(o.type||[]).map(t=>types[t.value]).find(Boolean)||'',
                license:'CC BY-SA 4.0',historical:true,approximate:o.position.type&&o.position.type!=='p'
            };
        }).filter(valid);
    }
    async function lookupGov(name,signal){
        const rows=await govRequest('searchByNameAndType',{placename:name,types:GOV_TYPES},signal);
        if(signal?.aborted)return;
        cacheSet('gov:'+norm(name),uniqueOptions(govCandidates(rows,name)));
    }
    async function lookupMeyersRef(ref,signal){
        const local=regionalHistoricalPlaces.filter(c=>c.meyersIds?.includes(ref));
        const rows=await govRequest('getObjectByExternalId',{system:'meyersgaz',ref},signal,{single:true});
        const linked=govCandidates(rows,'').map(c=>({...c,meyersIds:[...new Set([...(c.meyersIds||[]),ref])],sources:[...(c.sources||[]),meyersSource(ref)]}));
        return uniqueOptions([...linked,...local]);
    }
    function knownGovParents(candidate){
        if(!candidate.parentRefs?.length)return [];
        const refs=new Set(candidate.parentRefs),names=[];
        for(const [key,value] of cache)if(key.startsWith('gov:')){
            for(const place of value.items)if(refs.has(place.govId))names.push(place.name);
        }
        return [...new Set(names)];
    }
    function historicalOptions(names,index){
        return names.flatMap(n=>[...regionalMatches(n),...(index?index.regions.get(norm(n))||[]:[...cache.entries()].filter(([key])=>key.startsWith('gov-region:'+norm(n)+':')).flatMap(([,v])=>v.items)),...(readGov(n)||[]).map(c=>{
            const parents=index?[...new Set((c.parentRefs||[]).flatMap(ref=>index.parents.get(ref)||[]))]:knownGovParents(c);
            return parents.length?{...c,admin:c.admin||parents.join(', ')}:c;
        })]);
    }
    function sameLocality(a,b){
        if(a.key&&a.key===b.key)return true;
        if(isAdministrative(a)!==isAdministrative(b))return false;
        const names=c=>new Set([c.name,...(c.aliases||[])].map(norm).filter(Boolean));
        const first=names(a), second=names(b);
        if(![...first].some(n=>second.has(n)))return false;
        const dist=km(a,b);
        const sameAdmin=norm(a.admin)&&norm(a.admin)===norm(b.admin);
        const differentAdmin=norm(a.admin)&&norm(b.admin)&&norm(a.admin)!==norm(b.admin);
        // Slightly different survey points or modern municipal centres are not
        // separate inhabited places. Keep distinct nearby homonyms separate.
        return dist<.8||dist<2.1&&!differentAdmin||dist<4&&sameAdmin;
    }
    function uniqueOptions(list){
        const arr=[];
        for(const c of list.filter(valid)){
            const same=arr.find(x=>sameLocality(x,c));
            const sources=c.sources||[{name:c.source||'Local record',url:c.sourceUrl,license:c.license}];
            if(!same){arr.push({...c,sources:[...sources]});continue;}
            const combined=[...(same.sources||[]),...sources].filter((x,i,a)=>a.findIndex(y=>y.name===x.name&&y.url===x.url)===i);
            const aliases=[...new Set([same.name,c.name,...(same.aliases||[]),...(c.aliases||[])].filter(Boolean))];
            const periods=[...(same.namePeriods||[]),...(c.namePeriods||[])];
            const admin=same.admin||c.admin,region=same.region||c.region,country=same.country||c.country;
            const meyersIds=[...new Set([...(same.meyersIds||[]),...(c.meyersIds||[])])];
            if((!same.historical&&c.historical&&!c.approximate)||(same.approximate&&!c.approximate))Object.assign(same,c);
            Object.assign(same,{sources:combined,aliases,namePeriods:periods,admin,region,country,placeType:same.placeType||c.placeType,meyersIds});
        }
        return arr;
    }
    // Wikidata exact-label lookup: small batched queries, not a global fuzzy scan.
    // Includes aliases, geographical coordinates and administrative context.
    let lastQuery=0, busyUntil=0;
    async function gazetteer(names,signal) {
        const distinct=[...new Map(names.map(n=>[norm(n),n])).values()].filter(n=>n&&n.length<=100);
        if(!distinct.length)return;
        if(Date.now()<busyUntil)throw Error('The place database is busy. Please try again later.');
        const wait=Math.max(0,1600-(Date.now()-lastQuery));if(wait)await new Promise(r=>setTimeout(r,wait));
        if(signal?.aborted)throw new DOMException('Aborted','AbortError');
        const langs=['de','en','fr','it','pl','cs','es','nl'];
        const rows=distinct.flatMap((name,i)=>{
            const title=name.replace(/(^|[\s-])\p{L}/gu,m=>m.toUpperCase());
            return [...new Set([name,title])].flatMap(word=>langs.map(lang=>'('+JSON.stringify(String(i))+' '+JSON.stringify(word)+'@'+lang+')'));
        }).join('\n');
        const query='SELECT DISTINCT ?idx ?item ?coord ?itemLabel ?adminLabel ?regionLabel ?countryLabel ?typeLabel WHERE {\n'+
            'VALUES (?idx ?lookup) {\n'+rows+'\n}\n'+
            '{ ?item rdfs:label ?lookup. } UNION { ?item skos:altLabel ?lookup. }\n'+
            '?item wdt:P625 ?coord. FILTER(EXISTS {?item wdt:P31/wdt:P279* wd:Q486972} || EXISTS {?item wdt:P31/wdt:P279* wd:Q56061})\n'+
            'OPTIONAL {?item wdt:P31 ?type.} OPTIONAL {?item wdt:P131 ?admin. OPTIONAL {?admin wdt:P131 ?region.}} OPTIONAL {?item wdt:P17 ?country.}\n'+
            'SERVICE wikibase:label { bd:serviceParam wikibase:language "de,en,fr,it,pl,cs,es,nl". }\n} LIMIT 1500';
        const url='https://query.wikidata.org/sparql?format=json&query='+encodeURIComponent(query);
        const timeout=new AbortController(),abort=()=>timeout.abort();
        signal?.addEventListener('abort',abort,{once:true});
        const timer=setTimeout(abort,24000);
        const started=Date.now();lastQuery=started;
        try{
            const response=await fetch(url,{headers:{Accept:'application/sparql-results+json'},signal:timeout.signal,credentials:'omit'});
            if(response.status===429||response.status===503){busyUntil=Date.now()+Math.max(60000,(Number(response.headers.get('Retry-After'))||0)*1000);throw Error('The place database is temporarily rate-limited. Try again in a minute.');}
            if(!response.ok)throw Error('The place database could not be reached. Try again later.');
            const data=await response.json(), all=distinct.map(()=>[]);
            for(const row of data?.results?.bindings||[]){
                const index=Number(row.idx?.value);
                const coord=row.coord?.value?.match(/Point\(([-.\d]+) ([-.\d]+)\)/i);
                if(!all[index]||!coord)continue;
                const text=field=>{const value=row[field]?.value||'';return /^Q\d+$/.test(value)?'':value;};
                all[index].push({key:row.item?.value,lon:Number(coord[1]),lat:Number(coord[2]),name:text('itemLabel')||distinct[index],admin:text('adminLabel'),region:text('regionLabel'),country:text('countryLabel'),matched:distinct[index],placeType:text('typeLabel'),source:'Wikidata'});
            }
            distinct.forEach((name,i)=>cacheSet(norm(name),uniqueOptions(all[i])));
            // Keep the shared query service within its processing budget.
            if(Date.now()-started>10000)busyUntil=Date.now()+Math.min(60000,Date.now()-started);
        }catch(e){if(!signal?.aborted){busyUntil=Math.max(busyUntil,Date.now()+15000);if(e.name==='AbortError')throw Error('Place lookup timed out. Please try again later.');}throw e;}
        finally{clearTimeout(timer);signal?.removeEventListener('abort',abort);}
    }
    // Optional manual refinement only: public Photon is intended for occasional
    // interactive searches, never automatic tree-wide geocoding.
    let lastManual=0;
    async function manualSearch(text,anchor,signal) {
        const parsed=parsePlace(text);if(!parsed)return [];
        if(Date.now()-lastManual<1500)throw Error('Please wait a moment before searching again.');
        lastManual=Date.now();
        const u=new URL('https://photon.komoot.io/api/');u.searchParams.set('q',[parsed.main,...parsed.qualifiers].join(', '));
        u.searchParams.set('limit','12');
        for(const layer of ['city','district','locality'])u.searchParams.append('layer',layer);
        if(anchor){u.searchParams.set('lat',anchor.lat);u.searchParams.set('lon',anchor.lon);u.searchParams.set('zoom','11');}
        const res=await fetch(u,{signal,credentials:'omit'});
        if(!res.ok)throw Error('Search is temporarily unavailable. You can also choose a point on the map.');
        return uniqueOptions((await res.json()).features?.map(f=>{
            const p=f.properties||{},[lon,lat]=f.geometry?.coordinates||[];
            return {key:'osm:'+p.osm_type+':'+p.osm_id,lon,lat,name:p.name||p.city||parsed.main,admin:p.city||p.county,region:p.state,country:p.country,matched:parsed.main,placeType:p.type||p.osm_value||'',source:'OpenStreetMap / Photon'};
        })||[]);
    }
    function regionalHubs(previous){
        const clusters=[];
        for(const [key,r] of previous){
            if(!r?.candidate||r.confidence==='Low'||r.spellingVariant)continue;
            const person=key.slice(0,key.lastIndexOf(':'));
            const term=r.term||norm(r.candidate.name);
            let hub=clusters.find(h=>km(h.c,r.candidate)<95);
            if(!hub){hub={c:r.candidate,people:new Set(),terms:new Set(),weight:0};clusters.push(hub);}
            hub.terms.add(term);
            if(hub.people.has(person))continue;
            hub.people.add(person);
            hub.weight+=r.confidence==='Confirmed'?2:r.confidence==='High'?1.5:.65;
        }
        return clusters.sort((a,b)=>b.weight-a.weight).slice(0,8);
    }
    function familyContext(state,event,previous,hubs=regionalHubs(previous)){
        const near=[],p=id(event.person.id),term=norm(event.parsed?.main);
        const useful=r=>r?.candidate&&r.confidence!=='Low'&&!r.spellingVariant&&(r.confidence==='Confirmed'||r.term!==term);
        const other=previous.get(p+':'+(event.kind==='birth'?'death':'birth'));
        if(useful(other))near.push({c:other.candidate,weight:2.5,confidence:other.confidence,person:p});
        const seen=new Set([p]),queue=[{person:p,depth:0}];
        for(let i=0;i<queue.length&&queue.length<180;i++){
            const v=queue[i];if(v.depth>=6)continue;
            for(const edge of state.graph.graph.get(v.person)||[]){
                if(seen.has(edge.to))continue;seen.add(edge.to);
                const dep=v.depth+1;queue.push({person:edge.to,depth:dep});
                const results=['birth','death'].map(k=>previous.get(edge.to+':'+k)).filter(useful);
                for(const result of results){
                    const certainty=result.confidence==='Confirmed'?1.5:result.confidence==='High'?1:.45;
                    near.push({c:result.candidate,weight:certainty*4/(dep**1.25)/Math.max(1,results.length)/edge.weight,confidence:result.confidence,person:edge.to});
                }
            }
        }
        // The dominant region of the family is useful even if this particular
        // branch has few other recorded events. Do not let one homonym create
        // its own evidence by repeating it in a number of people.
        const eligible=hubs.filter(h=>h.people.size>=2&&(h.terms.size>1||!h.terms.has(term)));
        const peak=eligible[0]?.weight||0;
        for(const h of eligible.filter(h=>h.weight>=peak*.28).slice(0,4))
            near.push({c:h.c,weight:h.weight/peak,global:true});
        return near;
    }
    function rank(event,near,items) {
        if(!event.parsed)return [];
        const p=event.parsed;
        const base=norm(p.main), qualifiers=p.qualifiers.map(norm).filter(Boolean);
        const hasNamedSettlement=items.some(c=>!c.spellingVariant&&!isAdministrative(c)&&exactPlaceName(c,base));
        const combine=anchors=>{
            const map=new Map();
            for(const a of anchors){
                const key=a.c.lat+','+a.c.lon;
                const old=map.get(key);if(old)old.weight+=a.weight;else map.set(key,{c:a.c,weight:a.weight});
            }
            return [...map.values()];
        };
        const local=combine(near.filter(x=>!x.global)),regional=combine(near.filter(x=>x.global));
        function proximity(candidate,anchors,amplitude){
            if(!anchors.length)return {score:0,closest:Infinity,total:0};
            let weighted=0,total=0,closest=Infinity,support=0;
            for(const a of anchors){
                const d=km(candidate,a.c);
                closest=Math.min(closest,d);total+=a.weight;
                weighted+=a.weight*(Math.exp(-d/38)*.7+Math.exp(-d/150)*.3-Math.min(1.15,Math.log1p(d/150)*.48));
                if(d<75)support+=a.weight;
            }
            // A plausible nearby match should beat a distant same-name result,
            // even if its database label or historical date is less complete.
            const best=Math.exp(-closest/55)-Math.min(1,Math.log1p(closest/150)*.5);
            return {score:amplitude*(.55*best+.45*weighted/total)+3*support/total,closest,total};
        }
        return items.map(c=>{
            const cname=norm(c.name),matched=norm(c.matched),place=norm(label(c));
            const exact=!c.spellingVariant&&exactPlaceName(c,base);
            let textual=c.spellingVariant?(base.length>=8?4.8:3.2):exact?6:-5;
            if(exact&&sourceAgreement(c))textual+=2;
            if(nonSettlement(c)&&hasNamedSettlement&&!exact)textual-=12;
            if(cname===base)textual+=.7;
            const administrative=isAdministrative(c);
            if(p.administrative)textual+=administrative?9:-9;
            else if(administrative&&hasNamedSettlement)textual-=12;
            const matchCount=qualifiers.filter(q=>(' '+place+' ').includes(' '+q+' ')).length;
            textual+=matchCount*24-(qualifiers.length-matchCount)*2.5;
            const eventYear=Number(String(event.date||'').match(/\b\d{3,4}\b/g)?.at(-1));
            const periods=(c.namePeriods||[]).filter(n=>norm(n.value)===base||p.names.some(x=>norm(x)===norm(n.value)));
            const bounded=periods.filter(x=>x.from!=null||x.to!=null);
            if(Number.isFinite(eventYear)&&eventYear>0&&bounded.length){
                if(bounded.some(x=>(x.from==null||eventYear>=x.from)&&(x.to==null||eventYear<=x.to)))textual+=1.3;
                else if(periods.every(x=>x.from!=null||x.to!=null))textual-=1.1;
            }
            // A linked 1912 gazetteer entry supports the historical identity, but never overrides written district or family-distance evidence.
            if(c.meyersIds?.length)textual+=.6;
            if(c.approximate)textual-=1.5;
            const family=proximity(c,local,19),region=proximity(c,regional,local.length?7:17);
            const closest=Math.min(family.closest,region.closest);
            return {candidate:c,score:textual+family.score+region.score,closest,localClosest:family.closest,regionalClosest:region.closest,total:family.total+region.total,matchCount,exact,administrative,actualName:exactPlaceName(c,base)};
        }).sort((a,b)=>b.matchCount-a.matchCount||b.score-a.score||a.closest-b.closest||label(a.candidate).localeCompare(label(b.candidate)));
    }
    function confidenceOptions(event,ranked){
        const first=ranked[0];
        if(!first||event.parsed?.administrative||first.administrative||!first.actualName||first.candidate.spellingVariant)return ranked;
        // A historic county named after an exact matching town should not
        // make that town uncertain. Keep it in the manual alternatives list.
        return ranked.filter((r,i)=>i===0||(!r.administrative&&!nonSettlement(r.candidate)&&(r.actualName||r.candidate.spellingVariant)));
    }
    // A one-character spelling difference is only a suggestion, never a
    // confirmed identification. Index deletion signatures for recorded names
    // rather than comparing every person with every gazetteer result.
    function typoSignatures(word){
        if(word.length<4||word.length>100)return [];
        const keys=new Set([word]);
        for(let i=0;i<word.length;i++)keys.add(word.slice(0,i)+word.slice(i+1));
        return [...keys];
    }
    function oneLetterOff(a,b){
        if(a===b||Math.min(a.length,b.length)<4||Math.abs(a.length-b.length)>1)return false;
        if(a.length===b.length){
            const diff=[];for(let i=0;i<a.length;i++)if(a[i]!==b[i])diff.push(i);
            return diff.length===1||(diff.length===2&&diff[1]===diff[0]+1&&a[diff[0]]===b[diff[1]]&&a[diff[1]]===b[diff[0]]);
        }
        if(a.length>b.length)[a,b]=[b,a];
        let i=0;while(i<a.length&&a[i]===b[i])i++;
        return a.slice(i)===b.slice(i+1);
    }
    function buildTypoOptions(state,eventOptions){
        const queryIndex=new Map(),options=new Map(),pool=new Map();
        for(const e of state.items){
            if(e.override||!e.parsed)continue;
            for(const word of e.parsed.names.map(norm)){
                if(options.has(word))continue;
                options.set(word,new Map());
                for(const signature of typoSignatures(word)){
                    if(!queryIndex.has(signature))queryIndex.set(signature,new Set());
                    queryIndex.get(signature).add(word);
                }
            }
        }
        const add=c=>{
            if(!valid(c))return;
            const key=c.key||[norm(c.name),c.lat,c.lon].join(':');
            const old=pool.get(key);
            if(!old)pool.set(key,c);
            else if(!old.admin&&c.admin)pool.set(key,{...old,...c,aliases:[...new Set([old.name,c.name,...(old.aliases||[]),...(c.aliases||[])])]});
        };
        for(const candidates of eventOptions.values())for(const c of candidates)add(c);
        for(const e of state.items)if(e.override)add(e.override);
        for(const c of regionalHistoricalPlaces)add(c);
        for(const {items} of cache.values())for(const c of items)add(c);
        for(const [key,c] of pool){
            const names=[...new Set([c.name,...(c.aliases||[])].map(norm).filter(Boolean))];
            const words=new Set();
            for(const alias of names)for(const signature of typoSignatures(alias))
                for(const word of queryIndex.get(signature)||[])if(oneLetterOff(word,alias))words.add(word);
            for(const word of words){
                if(names.includes(word))continue;
                options.get(word)?.set(key,c);
            }
        }
        return options;
    }
    function nearbySpellingOptions(e,standard,near,typos){
        if(!e.parsed)return [];
        const anchors=near;
        if(!anchors.length)return [];
        const found=new Map();
        for(const word of e.parsed.names.map(norm))for(const [key,c] of typos.get(word)||[]){
            if(found.has(key))continue;
            if(standard.some(x=>sameLocality(x,c)))continue;
            const nearby=anchors.filter(a=>km(a.c,c)<=35);
            if(!nearby.some(a=>a.confidence==='High'||a.confidence==='Confirmed')&&new Set(nearby.map(a=>a.person)).size<2)continue;
            found.set(key,{...c,spellingVariant:true});
        }
        return [...found.values()];
    }
    function calculateInference(state){
        const groups=new Map(),eventOptions=new Map(),index={regions:new Map(),parents:new Map()};
        for(const [key,value] of cache){
            if(key.startsWith('gov-region:')){const term=key.split(':')[1];if(!index.regions.has(term))index.regions.set(term,[]);index.regions.get(term).push(...value.items);}
            else if(key.startsWith('gov:'))for(const c of value.items){if(!c.govId)continue;if(!index.parents.has(c.govId))index.parents.set(c.govId,[]);index.parents.get(c.govId).push(c.name);}
        }
        for(const e of state.items){
            if(!e.parsed||e.override)continue;
            const key=JSON.stringify(e.parsed.names);
            if(!groups.has(key))groups.set(key,uniqueOptions([...historicalOptions(e.parsed.names,index),...e.parsed.names.flatMap(n=>readCache(n)||[])]));
            const candidates=groups.get(key);
            eventOptions.set(e.key,e.regional?.length?uniqueOptions([...candidates,...e.regional]):candidates);
        }
        const typos=buildTypoOptions(state,eventOptions);
        let previous=new Map();
        for(let pass=0;pass<5;pass++){
            const next=new Map(),hubs=regionalHubs(previous);
            for(const e of state.items){
                const term=norm(e.parsed?.main);
                if(e.excluded){e.ranked=[];next.set(e.key,null);continue;}
                if(e.override){e.ranked=[];next.set(e.key,{candidate:e.override,confidence:'Confirmed',term});continue;}
                const candidates=eventOptions.get(e.key)||[];if(e.saved&&!candidates.length){e.ranked=e.saved.ranked||[];next.set(e.key,e.saved.result);continue;}
                const hasTypos=e.parsed?.names.some(n=>typos.get(norm(n))?.size);
                const near=pass&&(candidates.length||hasTypos)?familyContext(state,e,previous,hubs):[];
                let ranked=rank(e,near,candidates);
                const first=ranked[0],initialOptions=confidenceOptions(e,ranked),marginBefore=initialOptions.length>1?first.score-initialOptions[1].score:Infinity;
                const reliable=first?.exact&&(!e.parsed.qualifiers.length||first.matchCount>0)&&first.closest<65&&marginBefore>=2.5;
                const explicitReliable=first?.exact&&first.matchCount>0&&marginBefore>=2;
                if(pass&&hasTypos&&!reliable&&!explicitReliable){
                    const alternatives=nearbySpellingOptions(e,candidates,near,typos);
                    if(alternatives.length)ranked=rank(e,near,[...candidates,...uniqueOptions(alternatives)]);
                }
                e.ranked=ranked;
                if(!ranked.length){next.set(e.key,null);continue;}
                const credible=confidenceOptions(e,ranked),best=ranked[0],margin=credible.length>1?best.score-credible[1].score:Infinity;
                const explicit=best.matchCount>0,close=best.closest<65;
                // Explicit administrative qualifiers are constraints, not just scoring bonuses.
                if(e.parsed.qualifiers.length&&!explicit){next.set(e.key,null);continue;}
                let confidence='Low';
                if(explicit&&margin>=2||best.exact&&close&&margin>=2.5)confidence='High';
                else if(best.exact&&(margin>=1.15||credible.length===1)&&(!best.total||best.closest<230))confidence='Medium';
                if(credible.length===1&&best.exact&&(e.parsed.main.trim().includes(' ')||explicit)&&(!Number.isFinite(best.closest)||best.closest<230))confidence='High';
                if(margin<1.6)confidence='Low';
                if(best.candidate.approximate&&confidence==='High')confidence='Medium';
                if(best.exact&&close&&margin>=4&&(!best.candidate.approximate||best.closest<15))confidence='High';
                if(best.exact&&best.actualName&&sourceAgreement(best.candidate)&&close&&margin>=2.5&&!best.administrative&&!nonSettlement(best.candidate)&&!best.candidate.approximate)confidence='High';
                if(best.candidate.spellingVariant)confidence=best.closest<=35&&margin>=2.5?'Medium':'Low';
                if(best.administrative&&!e.parsed.administrative)confidence='Low';
                if(String(e.raw||'').includes('?'))confidence='Low';
                const far=pass>0&&best.total&&best.closest>180&&!explicit;
                // If the only plausible-name match is a distant outlier, keep
                // the alternatives in the review list instead of drawing a
                // potentially fictitious migration line across countries.
                if(far){next.set(e.key,null);continue;}
                next.set(e.key,{candidate:best.candidate,confidence,margin,term,alternativeCount:credible.length,spellingVariant:!!best.candidate.spellingVariant});
            }
            previous=next;
        }
        for(const e of state.items)e.result=previous.get(e.key)||null;
    }
    if(workerMode){
        self.onmessage=({data})=>{
            try{
                cache.clear();for(const [k,v] of data.cache)cache.set(k,v);
                const state={items:data.items,graph:{graph:data.graph}};
                calculateInference(state);
                self.postMessage({version:data.version,results:state.items.map(e=>({result:e.result,ranked:e.ranked}))});
            }catch(err){self.postMessage({version:data.version,error:err.message});}
        };
        return;
    }
    let libraryPromise;
    function library(){
        if(!libraryPromise){
            const version='5.6.1',base='https://cdn.jsdelivr.net/npm/maplibre-gl@'+version+'/dist/';
            const css=document.createElement('link');css.rel='stylesheet';css.href=base+'maplibre-gl.css';document.head.append(css);
            libraryPromise=new Promise((resolve,reject)=>{
                if(window.maplibregl){resolve(window.maplibregl);return;}
                const script=document.createElement('script');script.src=base+'maplibre-gl.js';
                script.onload=()=>window.maplibregl?resolve(window.maplibregl):reject(Error('Map engine unavailable.'));
                script.onerror=()=>reject(Error('Map engine unavailable.'));document.head.append(script);
            }).catch(e=>{libraryPromise=null;throw e;});
        }
        return libraryPromise;
    }
    // The tree editor uses the same resolved place identity as the Map tab.
function personRecordEvents(person){
    if(!person)return [];
    const result=['birth','death'].map(kind=>({kind,type:kind,date:person[kind]||'',raw:String(person[kind+'Place']||'').trim()}));
    const marriages=Object.entries(person.partnerships||{}).filter(([,r])=>r&&(r.marriage||r.marriagePlace)).map(([partnerId,r])=>({kind:'marriage@'+partnerId,type:'marriage',partnerId,date:r.marriage||'',raw:String(r.marriagePlace||'').trim()}));
    const legacy={kind:'marriage',type:'marriage',date:person.marriage||'',raw:String(person.marriagePlace||'').trim()};
    if((legacy.date||legacy.raw)&&!marriages.some(m=>(!legacy.date||m.date===legacy.date)&&(!legacy.raw||m.raw===legacy.raw)))marriages.push(legacy);
    return result.concat(marriages);
}

    const eventType=kind=>String(kind).startsWith('marriage')?'marriage':kind;
    const eventLabel=kind=>({birth:'Birth',death:'Death',marriage:'Marriage'})[eventType(kind)]||'Record';
    function personLocation(person,kind){
        const record=personRecordEvents(person).find(r=>r.kind===kind);if(!record?.raw)return null;
        const {raw,date}=record;
        const manual=person.mapLocations?.[kind];
        if(manual?.raw===raw){if(manual.excluded)return null;if(valid(manual.candidate))return {candidate:manual.candidate,confidence:'Confirmed'};}
        const saved=person.mapResults?.[kind];
        return saved?.raw===raw&&saved.date===date&&valid(saved.result?.candidate)?saved.result:null;
    }
    function create(options) {
        const state={map:null,lib:null,visible:false,tree:null,signature:'',items:[],people:[],byEvent:new Map(),graph:null,selected:null,style:'light',busy:false,job:null,pick:null,needsFit:true,manualJob:null};
        const panel=$('panel-map'), mapEl=$('family-map'), viewport=$('family-map-viewport');
        const leaderboard=document.createElement('div'), columnLabels=document.createElement('div');
        let exportPreview=false,lastAutoFit=null;
        const EXPORT_WIDTH=1440,EXPORT_HEIGHT=900,EXPORT_SCALE=2,EXPORT_HEADER=86;
        const previewFlag=(key,normal)=>exportPreview?!!exportChecks[key]?.checked:normal;
        leaderboard.className='map-column-ranking';
        leaderboard.style.cssText='position:absolute;right:12px;bottom:32px;z-index:5;width:min(220px,46%);max-height:42%;overflow:auto;background:rgba(255,255,255,.96);border:1px solid #dce3e9;border-radius:10px;padding:12px;color:#293e5b;font:12px system-ui;box-shadow:0 3px 14px #00000012';
        columnLabels.className='map-column-labels';
        columnLabels.style.cssText='position:absolute;inset:0;pointer-events:none;overflow:hidden;z-index:4';
        leaderboard.hidden=true;columnLabels.hidden=true;
        const columnLabelWrap=document.createElement('label'),columnLabelToggle=document.createElement('input');
        columnLabelToggle.type='checkbox';columnLabelToggle.checked=true;columnLabelWrap.hidden=true;
        columnLabelWrap.style.cssText='display:flex;align-items:center;gap:6px';
        columnLabelWrap.append(columnLabelToggle,document.createTextNode(' Show place names and counts'));
        columnLabelToggle.onchange=()=>updateColumnLabels();
        let selectedColumnKey=null,columnPeopleOpen=false,columnPeopleSignature='';
        const selectedColumnTag=document.createElement('div'),columnPeoplePanel=document.createElement('section');
        selectedColumnTag.className='map-column-selection';selectedColumnTag.hidden=true;
        selectedColumnTag.style.cssText='position:absolute;z-index:9;max-width:min(220px,calc(100% - 12px));box-sizing:border-box;pointer-events:auto;background:#fffffff7;border:1px solid #c9d2dd;border-top:2px solid #344d68;border-radius:3px;padding:6px 9px 5px;box-shadow:0 2px 8px #0002;color:#25394f;font:12px system-ui;display:grid;grid-template-columns:1fr auto;column-gap:9px;row-gap:2px;align-items:start';
        const selectedColumnText=document.createElement('strong'),selectedColumnCount=document.createElement('span'),columnPeopleButton=document.createElement('button'),columnTagClose=document.createElement('button'),selectedColumnMeta=document.createElement('div');
        selectedColumnText.style.cssText='min-width:0;overflow-wrap:anywhere;font:600 16px/1.15 Georgia,serif';
        selectedColumnMeta.style.cssText='grid-column:1/-1;display:flex;align-items:center;gap:10px;justify-content:space-between';
        selectedColumnCount.style.cssText='font:12px/1.25 system-ui;font-variant-numeric:tabular-nums;color:#4f6173;white-space:nowrap';
        columnPeopleButton.type='button';columnPeopleButton.textContent='View people';columnPeopleButton.style.cssText='white-space:nowrap;border:0;border-bottom:1px solid #92a5ba;border-radius:0;padding:2px 0;min-height:0;background:transparent;color:#345778;font:600 11px/1.25 system-ui;cursor:pointer';columnPeopleButton.setAttribute('aria-expanded','false');
        columnTagClose.type='button';columnTagClose.textContent='×';columnTagClose.setAttribute('aria-label','Clear selected place');columnTagClose.style.cssText='border:0;background:transparent;color:#657080;font:17px/1 system-ui;cursor:pointer;padding:0 1px;min-height:18px;min-width:18px;border-radius:0';
        selectedColumnMeta.append(selectedColumnCount,columnPeopleButton);selectedColumnTag.append(selectedColumnText,columnTagClose,selectedColumnMeta);
        columnPeoplePanel.className='map-column-people';columnPeoplePanel.hidden=true;columnPeoplePanel.setAttribute('aria-label','People associated with selected place');
        columnPeoplePanel.style.cssText='position:absolute;right:12px;top:12px;z-index:10;width:min(290px,65%);max-height:calc(100% - 48px);box-sizing:border-box;display:flex;flex-direction:column;overflow:hidden;background:#fffffff9;border:1px solid #c9d2dd;border-top:2px solid #344d68;border-radius:3px;padding:7px 8px 4px;color:#25394f;font:12px/1.25 system-ui;box-shadow:0 2px 10px #0002';
        const columnPeopleHeader=document.createElement('div'),columnPeopleTitle=document.createElement('strong'),columnPeopleClose=document.createElement('button'),columnPeopleCount=document.createElement('div'),columnPeopleList=document.createElement('div');
        columnPeopleHeader.style.cssText='display:flex;align-items:center;justify-content:space-between;gap:5px;flex-shrink:0';
        columnPeopleTitle.style.cssText='font:600 17px/1.15 Georgia,serif;overflow-wrap:anywhere';
        columnPeopleClose.type='button';columnPeopleClose.textContent='×';columnPeopleClose.setAttribute('aria-label','Close people list');columnPeopleClose.style.cssText='border:0;background:transparent;color:#657080;font:18px/1 system-ui;cursor:pointer;padding:0 2px;min-width:22px;min-height:22px;border-radius:0';
        columnPeopleCount.style.cssText='color:#526376;font:10px/1.3 system-ui;margin:1px 0 5px;flex-shrink:0;font-variant-numeric:tabular-nums';
        columnPeopleList.style.cssText='min-height:0;overflow:auto;overscroll-behavior:contain;scrollbar-width:thin';
        columnPeopleHeader.append(columnPeopleTitle,columnPeopleClose);columnPeoplePanel.append(columnPeopleHeader,columnPeopleCount,columnPeopleList);
        for(const overlay of [selectedColumnTag,columnPeoplePanel])for(const event of ['click','dblclick','pointerdown','mousedown','touchstart','wheel'])overlay.addEventListener(event,e=>e.stopPropagation());
        mapEl.append(selectedColumnTag,columnPeoplePanel);
        function selectedColumn(){return (state.columnRanking||[]).find(p=>placeKey(p)===selectedColumnKey);}
        function closeColumnPeople(){columnPeopleOpen=false;if(exportPreview)exportChecks.people.checked=false;columnPeoplePanel.hidden=true;columnPeopleButton.setAttribute('aria-expanded','false');layoutMapOverlays();}
        function clearColumnSelection(){selectedColumnKey=null;selectedColumnTag.hidden=true;closeColumnPeople();exportChecks.people.disabled=true;columnPeopleSignature='';}
        function selectColumn(p){if(!p)return;if(selectedColumnKey!==placeKey(p)){closeColumnPeople();columnPeopleSignature='';}selectedColumnKey=placeKey(p);updateColumnLabels();updateColumnPeople();}
        columnTagClose.onclick=()=>{clearColumnSelection();updateColumnLabels();};
        columnPeopleClose.onclick=closeColumnPeople;
        columnPeopleButton.onclick=()=>{if(previewFlag('people',columnPeopleOpen)){closeColumnPeople();return;}columnPeopleOpen=true;if(exportPreview)exportChecks.people.checked=true;updateColumnPeople();};
        function updateColumnPeople(){
            const p=selectedColumn(),visible=!!p&&previewFlag('people',columnPeopleOpen);exportChecks.people.disabled=!p;columnPeoplePanel.hidden=!visible;columnPeopleButton.setAttribute('aria-expanded',String(visible));layoutMapOverlays();if(!visible)return;
            columnPeopleTitle.textContent=p.c.name;
            columnPeopleCount.textContent='n = '+p.people.size.toLocaleString('en-US')+' · Birth/death/marriage records';
            const rows=[...p.people].map(key=>({key,person:state.graph?.byId.get(key),kinds:p.eventKinds?.get(key)||new Set()})).filter(r=>r.person).sort((a,b)=>name(a.person).localeCompare(name(b.person))||a.key.localeCompare(b.key));
            const sig=JSON.stringify([selectedColumnKey,rows.map(r=>[r.key,personCaption(r.person),[...r.kinds]])]);
            if(sig===columnPeopleSignature)return;columnPeopleSignature=sig;
            const scroll=columnPeopleList.scrollTop;columnPeopleList.replaceChildren();
            for(const r of rows){
                const row=document.createElement('button');row.type='button';row.onclick=()=>options.openPerson(r.person.id);
                row.style.cssText='display:grid;gap:0;text-align:left;width:100%;box-sizing:border-box;padding:3px 1px;border:0;border-top:1px solid #e0e5eb;border-radius:0;min-height:0;background:transparent;color:inherit;font:12px/1.25 system-ui;overflow-wrap:anywhere;'+ 'cursor:pointer';
                const relation=state.relationships?.get(r.key)||'',caption=personCaption(r.person);
                const person=document.createElement('strong');person.textContent=relation&&caption.endsWith(' · '+relation)?caption.slice(0,-relation.length-3):caption;person.style.cssText='font:600 12px/1.25 system-ui;overflow-wrap:anywhere';
                const facts=document.createElement('small');facts.textContent=[relation,r.kinds.has('birth')?'Birth':'',r.kinds.has('death')?'Death':'',[...r.kinds].some(k=>eventType(k)==='marriage')?'Marriage':''].filter(Boolean).join(' · ');facts.style.cssText='font:10px/1.25 system-ui;color:#5a6b7c;overflow-wrap:anywhere';
                row.append(person);if(facts.textContent)row.append(facts);columnPeopleList.append(row);
            }
            columnPeopleList.scrollTop=scroll;layoutMapOverlays();
        }
        function positionSelectedColumn(){
            const p=selectedColumn(),map=state.map;if(!p||!map||display.value!=='columns'||!previewFlag('labels',true)){selectedColumnTag.hidden=true;if(!p&&selectedColumnKey!==null)clearColumnSelection();return;}
            const w=mapEl.clientWidth,h=mapEl.clientHeight,base=map.project([p.c.lon,p.c.lat]);
            const height=previewFlag('columns',true)?(held.get(placeKey(p))??(150+p.people.size/Math.max(1,state.columnRanking[0].people.size)*9000)):0,mpp=40075016.686*Math.cos(p.c.lat*Math.PI/180)/(512*Math.pow(2,map.getZoom()));
            const top=base.y-height/Math.max(.01,mpp)*Math.sin(map.getPitch()*Math.PI/180);
            if(base.x<0||base.x>w||(base.y<0&&top<0)||top>h){selectedColumnTag.hidden=true;return;}
            selectedColumnText.textContent=p.c.name;selectedColumnCount.textContent='n = '+p.people.size.toLocaleString('en-US');
            selectedColumnTag.hidden=false;
            selectedColumnTag.style.left=Math.max(6,Math.min(w-selectedColumnTag.offsetWidth-6,base.x-selectedColumnTag.offsetWidth/2))+'px';
            selectedColumnTag.style.top=Math.max(6,Math.min(h-selectedColumnTag.offsetHeight-6,top-selectedColumnTag.offsetHeight-16))+'px';
        }
        const arrivals=document.createElement('div');
        arrivals.style.cssText='position:absolute;left:12px;bottom:32px;z-index:6;display:flex;flex-direction:column;gap:6px;max-width:45%;pointer-events:none';
        mapEl.append(arrivals);
        let arrivalCounts=new Map(),arrivalTree=null,arrivalBaseline=false;
        const recentGains=new Map();
        const play=document.createElement('button');play.type='button';play.textContent='▶';play.title='Follow new arrivals';play.setAttribute('aria-label','Follow new arrivals');play.setAttribute('aria-pressed','false');play.style.cssText='position:absolute;bottom:32px;left:50%;transform:translateX(-50%);z-index:7;width:42px;height:42px;border:1px solid #dce3e9;border-radius:50%;background:white;color:#293e5b;box-shadow:0 2px 8px #0002;cursor:pointer;font-size:18px';play.hidden=true;mapEl.append(play);
        let playing=false,touring=false,tourVersion=0,queue=new Map(),held=new Map(),camera=null,activeArrival=null,audio=null;
        const arrivalTitle=document.createElement('div');arrivalTitle.style.cssText='position:absolute;top:18%;left:50%;transform:translateX(-50%);z-index:7;pointer-events:none;background:#fffffff5;border:1px solid #dce3e9;border-radius:10px;padding:8px 14px;box-shadow:0 3px 14px #0002;color:#293e5b;font:600 15px system-ui;white-space:nowrap';arrivalTitle.hidden=true;mapEl.append(arrivalTitle);
        const sound=document.createElement('button');sound.type='button';sound.textContent='♪';sound.title='Enable arrival sounds';sound.setAttribute('aria-pressed','false');sound.style.cssText='position:absolute;bottom:32px;left:calc(50% + 28px);z-index:7;width:34px;height:34px;border:1px solid #dce3e9;border-radius:50%;background:white;color:#293e5b;cursor:pointer';sound.hidden=true;mapEl.append(sound);let soundOn=true;sound.setAttribute('aria-pressed','true');sound.title='Mute arrival sounds';sound.style.background='#dcebe3';
        function unlockArrivalAudio(preview=false){if(!soundOn)return;try{audio ||= new (window.AudioContext||window.webkitAudioContext)();const ready=audio.resume();if(preview)ready.then(()=>arrivalChime()).catch(()=>{});else ready.catch(()=>{});}catch{}}
        sound.onclick=()=>{soundOn=!soundOn;sound.setAttribute('aria-pressed',String(soundOn));sound.title=soundOn?'Mute arrival sounds':'Enable arrival sounds';sound.style.background=soundOn?'#dcebe3':'white';if(soundOn)unlockArrivalAudio(true);};
        function arrivalChime(){if(!soundOn)return;if(audio?.state!=='running'){if(audio)audio.resume().then(()=>{if(audio.state==='running')arrivalChime();}).catch(()=>{});return;}for(const [i,hz] of [523.25,783.99].entries()){const t=audio.currentTime+i*.085,o=audio.createOscillator(),g=audio.createGain();o.type='sine';o.frequency.value=hz;g.gain.setValueAtTime(0,t);g.gain.linearRampToValueAtTime(.18,t+.018);g.gain.exponentialRampToValueAtTime(.001,t+.22);o.connect(g);g.connect(audio.destination);o.start(t);o.stop(t+.23);}}
        let lastShiftSound=0;function territoryShiftSound(){if(!soundOn||audio?.state!=='running'||Date.now()-lastShiftSound<450)return;lastShiftSound=Date.now();const t=audio.currentTime,o=audio.createOscillator(),g=audio.createGain(),filter=audio.createBiquadFilter();o.type='triangle';o.frequency.setValueAtTime(105,t);o.frequency.exponentialRampToValueAtTime(48,t+.38);filter.type='lowpass';filter.frequency.setValueAtTime(550,t);filter.frequency.exponentialRampToValueAtTime(120,t+.38);g.gain.setValueAtTime(.001,t);g.gain.linearRampToValueAtTime(.13,t+.07);g.gain.exponentialRampToValueAtTime(.001,t+.4);o.connect(filter);filter.connect(g);g.connect(audio.destination);o.start(t);o.stop(t+.42);}
        const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
        const placeKey=p=>p.c.key||norm(label(p.c));
        function paintColumns(){const features=(state.columns||[]).map(f=>held.has(f.properties.key)?{...f,geometry:{type:'Polygon',coordinates:f.geometry.coordinates.map(ring=>{const center=ring.slice(0,-1).reduce((a,p)=>[a[0]+p[0]/(ring.length-1),a[1]+p[1]/(ring.length-1)],[0,0]);const scale=Math.sqrt(Math.max(0,Math.min(1,held.get(f.properties.key)/Math.max(1,f.properties.totalHeight))));return ring.map(p=>[center[0]+(p[0]-center[0])*scale,center[1]+(p[1]-center[1])*scale]);})},properties:{...f.properties,base:held.get(f.properties.key)*(f.properties.baseFraction??0),height:held.get(f.properties.key)*(f.properties.topFraction??1)}}:f);state.map?.getSource('facidra-columns')?.setData(fc(features));}
        function stopTour(restore=true){tourVersion++;queue.clear();held.clear();touring=false;activeArrival=null;arrivalTitle.hidden=true;const old=camera;camera=null;if(old&&restore)state.map?.easeTo({...old,duration:450});paintColumns();}
        play.onclick=()=>{unlockArrivalAudio(!playing);playing=!playing;play.textContent=playing?'Ⅱ':'▶';play.setAttribute('aria-pressed',String(playing));if(!playing)stopTour();};
        async function runTour(){if(touring||!playing||!queue.size||!state.map)return;const map=state.map,v=++tourVersion;touring=true;camera={center:map.getCenter(),zoom:map.getZoom(),pitch:map.getPitch(),bearing:map.getBearing()};state.userNavigatedDuringSearch=true;state.needsFit=false;
            while(queue.size&&playing&&v===tourVersion&&state.visible){const [key,entry]=queue.entries().next().value;const {p,gain}=entry;queue.delete(key);activeArrival={key,p,gain};arrivalTitle.replaceChildren(document.createTextNode(p.c.name+'  '));const delta=document.createElement('strong');delta.textContent='+'+gain;delta.style.color='#28744d';arrivalTitle.append(delta);arrivalTitle.hidden=false;map.flyTo({center:[p.c.lon,p.c.lat],zoom:Math.max(7,Math.min(10,camera.zoom+1)),pitch:55,duration:500});await delay(520);if(v!==tourVersion)return;arrivalChime();const steps=arrivalTerritorySteps(key,p),duration=Math.max(500,steps.length*100),start=held.get(key)||0,t0=performance.now();let applied=0;await new Promise(resolve=>{function frame(now){if(v!==tourVersion){resolve();return;}const target=state.columns?.find(f=>f.properties.key===key)?.properties.totalHeight||0,t=Math.min(1,(now-t0)/duration);const progress=1-Math.pow(1-t,2);held.set(key,start+(target-start)*progress);const wanted=Math.min(steps.length,Math.floor(t*steps.length));if(applied<wanted){steps.step(applied++);}if(t===1&&applied<steps.length){requestAnimationFrame(frame);return;}paintColumns();scheduleColumnLabels();if(t<1)requestAnimationFrame(frame);else resolve();}requestAnimationFrame(frame);});if(v!==tourVersion)return;if(!queue.has(key))held.delete(key);paintColumns();await delay(100);}
            if(v!==tourVersion)return;stopTour();if(territoryToggle.checked)applyTerritories(territoryPending);
        }
        mapEl.addEventListener('pointerdown',ev=>{if(touring&&ev.target!==play&&ev.target!==sound){playing=false;play.textContent='▶';play.setAttribute('aria-pressed','false');stopTour(false);state.map?.stop();}});
        function updateArrivals(ranking){
            if(arrivalTree!==state.tree){stopTour(false);arrivalTree=state.tree;arrivalCounts=new Map();arrivalBaseline=false;recentGains.clear();arrivals.replaceChildren();}
            const next=new Map(ranking.map(p=>[p.c.key||norm(label(p.c)),p.people.size]));
            if(state.busy||arrivalBaseline){
                const gains=ranking.map(p=>({p,key:p.c.key||norm(label(p.c)),gain:p.people.size-(arrivalCounts.get(p.c.key||norm(label(p.c)))||0)})).filter(x=>x.gain>0).sort((a,b)=>b.gain-a.gain);
                if(!exportPreview&&playing&&$('map-display-mode').value==='columns'){for(const {p,key,gain} of gains){if(!held.has(key))held.set(key,Math.max(0,150+(p.people.size-gain)/Math.max(1,ranking[0].people.size)*9000)*(p.people.size>gain?1:0));queue.set(key,{p,gain:gain+(queue.get(key)?.gain||0)});}if(queue.size)queueMicrotask(runTour);}
                if(gains.length&&!playing&&!exportPreview)arrivalChime();
                for(const {p,key,gain} of gains.slice(0,5)){
                    const entry={gain,until:Date.now()+6500};recentGains.set(key,entry);
                    const toast=document.createElement('button');toast.type='button';toast.title='Go to '+p.c.name;toast.setAttribute('aria-label','Go to '+p.c.name+' ('+gain+' new people)');toast.style.cssText='appearance:none;pointer-events:auto;cursor:pointer;text-align:left;background:rgba(255,255,255,.97);border:1px solid #dce3e9;border-radius:8px;padding:9px 12px;box-shadow:0 3px 14px #0002;color:#293e5b;font:13px system-ui;transition:opacity .3s,transform .3s;opacity:0;transform:translateY(8px)';
                    const plus=document.createElement('strong');plus.textContent='+'+gain+' ';plus.style.color='#28744d';toast.append(plus,document.createTextNode(p.c.name));
                    toast.onpointerdown=ev=>ev.stopPropagation();
                    toast.onclick=ev=>{ev.stopPropagation();if(state.map){state.needsFit=false;state.userNavigatedDuringSearch=true;state.map.flyTo({center:[p.c.lon,p.c.lat],zoom:Math.max(11,state.map.getZoom()),duration:850});}};
                    arrivals.append(toast);while(arrivals.children.length>5)arrivals.firstElementChild.remove();
                    requestAnimationFrame(()=>{toast.style.opacity='1';toast.style.transform='translateY(0)';});
                    setTimeout(()=>{toast.style.opacity='0';toast.style.transform='translateY(6px)';setTimeout(()=>toast.remove(),300);if(recentGains.get(key)===entry){recentGains.delete(key);updateColumnLeaderboard();}},6500);
                }
            }
            arrivalCounts=next;arrivalBaseline=true;
        }
        mapEl.append(columnLabels,leaderboard);
        function updateColumnLeaderboard(){
            const active=$('map-display-mode').value==='columns';
            leaderboard.hidden=!previewFlag('ranking',active);columnLabels.hidden=!(active||exportPreview&&exportChecks.labels.checked);columnLabelWrap.hidden=!active;if(!active)clearColumnSelection();branchWrap.hidden=!active&&display.value!=='territories';updateTeamStats();play.hidden=!active||exportPreview;sound.hidden=!active||exportPreview;arrivals.hidden=exportPreview;arrivals.style.display=exportPreview?'none':'flex';if(!active&&touring)stopTour(false);
            if(!active&&!exportPreview){updateExportInfo();return;}
            leaderboard.replaceChildren();
            const title=document.createElement('strong');title.textContent='Top family places';title.style.cssText='display:block;font-size:14px;margin-bottom:8px';leaderboard.append(title);
            for(const [i,p] of (state.columnRanking||[]).slice(0,10).entries()){
                const row=document.createElement('div');row.style.cssText='display:flex;align-items:center;gap:7px;padding:6px 0;border-top:1px solid #edf0f3;font-variant-numeric:tabular-nums';
                const rank=document.createElement('span');rank.textContent=i+1;rank.style.cssText='color:#84909c;width:16px;flex:none';
                const name=document.createElement('span');name.textContent=p.c.name;name.title=label(p.c);name.style.cssText='flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap';
                const count=document.createElement('strong');count.textContent=p.people.size.toLocaleString('en-US');const gain=recentGains.get(p.c.key||norm(label(p.c)));if(gain&&gain.until>Date.now()){const delta=document.createElement('span');delta.textContent='+'+gain.gain;delta.style.cssText='color:#28744d;font-weight:600';row.append(rank,name,count,delta);}else row.append(rank,name,count);leaderboard.append(row);
                row.style.cursor='pointer';row.onclick=()=>{selectColumn(p);state.map?.easeTo({center:[p.c.lon,p.c.lat],zoom:Math.max(9,state.map.getZoom()),duration:500});};
            }
            updateColumnLabels();updateColumnPeople();updateExportInfo();
        }
        let labelTimer=0;
        function scheduleColumnLabels(){if(columnLabels.hidden||labelTimer)return;labelTimer=setTimeout(()=>{labelTimer=0;updateColumnLabels();},90);}
        function updateColumnLabels(){
            if(columnLabels.hidden||!state.map)return;
            const map=state.map,w=mapEl.clientWidth,h=mapEl.clientHeight,placed=[];
            columnLabels.replaceChildren();
            const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');svg.setAttribute('width','100%');svg.setAttribute('height','100%');svg.style.position='absolute';columnLabels.append(svg);
            const labels=previewFlag('labels',columnLabelToggle.checked)?(state.columnRanking||[]).slice(0,8).filter(p=>placeKey(p)!==selectedColumnKey):[];if(!exportPreview&&columnLabelToggle.checked&&activeArrival&&activeArrival.key!==selectedColumnKey&&!labels.some(p=>placeKey(p)===activeArrival.key))labels.unshift(activeArrival.p);
            for(const p of labels){
                const base=map.project([p.c.lon,p.c.lat]);
                const height=previewFlag('columns',display.value==='columns')?(held.get(placeKey(p))??(150+p.people.size/Math.max(1,state.columnRanking[0].people.size)*9000)):0;
                const mpp=40075016.686*Math.cos(p.c.lat*Math.PI/180)/(512*Math.pow(2,map.getZoom()));
                const anchor={x:base.x,y:base.y-height/Math.max(.01,mpp)*Math.sin(map.getPitch()*Math.PI/180)};
                if(base.x<0||base.x>w||anchor.y<0||anchor.y>h)continue;
                const tag=document.createElement('div');tag.textContent=p.c.name+' · '+p.people.size.toLocaleString('en-US');const gain=recentGains.get(p.c.key||norm(label(p.c)));if(gain&&gain.until>Date.now()){const delta=document.createElement('span');delta.textContent='  +'+gain.gain;delta.style.color='#28744d';tag.append(delta);}tag.style.cssText='position:absolute;white-space:nowrap;background:rgba(255,255,255,.94);border:1px solid #dce3e9;border-radius:5px;padding:3px 7px;font:600 12px system-ui;color:#293e5b';columnLabels.append(tag);
                const tw=tag.offsetWidth,th=tag.offsetHeight;
                const right=anchor.x+tw+26<w;let x=Math.max(3,Math.min(w-tw-3,right?anchor.x+22:anchor.x-tw-22)),y=Math.max(3,anchor.y-th/2-8);
                for(let n=0;n<12&&placed.some(b=>x<b.x+b.w+4&&x+tw+4>b.x&&y<b.y+b.h+4&&y+th+4>b.y);n++)y-=th+5;
                if(y<3){tag.remove();continue;}
                tag.style.left=x+'px';tag.style.top=y+'px';placed.push({x,y,w:tw,h:th});
                const line=document.createElementNS('http://www.w3.org/2000/svg','line');line.setAttribute('x1',anchor.x);line.setAttribute('y1',anchor.y);line.setAttribute('x2',right?x:x+tw);line.setAttribute('y2',y+th/2);line.setAttribute('stroke','#657080');line.setAttribute('stroke-width','1');svg.append(line);
            }
            positionSelectedColumn();
        }
        const status=$('map-status'), locate=$('map-locate'), from=$('map-gen-from'),to=$('map-gen-to'),mode=$('map-gen-mode');
        const searchActions=document.createElement('div');
        searchActions.style.cssText='display:flex;flex-wrap:wrap;gap:6px;margin:6px 0';
        const searchAll=document.createElement('button'),searchUncertain=document.createElement('button');
        for(const [button,title] of [[searchAll,'Search all again'],[searchUncertain,'Recalculate uncertain places']]){
            button.type='button';button.className='secondary';button.textContent=title;button.style.flex='1 1 140px';searchActions.append(button);
        }
        locate.after(searchActions);
        const liveProgress=document.createElement('div');
        liveProgress.style.cssText='padding:14px 0 12px;margin:4px 0 8px;border-bottom:1px solid #dce3e9;color:#293e5b;font-variant-numeric:tabular-nums';
        const liveCount=document.createElement('div'),liveLabel=document.createElement('div'),liveTrack=document.createElement('div'),liveFill=document.createElement('div');
        liveCount.style.cssText='font-size:27px;font-weight:650;letter-spacing:-.04em;line-height:1.2';
        liveLabel.style.cssText='font-size:12px;color:#687584;margin:4px 0 10px';
        liveTrack.style.cssText='height:5px;background:#e4e9ee;border-radius:4px;overflow:hidden';
        liveFill.style.cssText='height:100%;width:0;background:#293e5b;border-radius:4px;transition:width .25s ease';
        liveTrack.append(liveFill);liveProgress.append(liveCount,liveLabel,liveTrack);searchActions.after(liveProgress);
        function updateLiveProgress(){
            const total=state.people.length, count=new Set(state.items.filter(e=>e.result).map(e=>id(e.person.id))).size;
            liveCount.textContent=count.toLocaleString('en-US')+' / '+total.toLocaleString('en-US');
            liveLabel.textContent='People on the map'+(state.busy?' · Searching…':'');
            liveFill.style.width=(total?100*count/total:0)+'%';
        }
        const scope=document.createElement('select');scope.id='map-person-scope';scope.innerHTML='<option value="ancestors" selected>Direct ancestors only</option><option value="all">Everyone</option>';
        const scopeWrap=document.createElement('div');scopeWrap.className='map-control';const scopeLabel=document.createElement('label');scopeLabel.htmlFor=scope.id;scopeLabel.textContent='People';scopeWrap.append(scopeLabel,scope);mode.closest('.map-control')?.before(scopeWrap);
        if(!scope.isConnected)locate.before(scopeWrap);
        const mapRoot=document.createElement('select');mapRoot.setAttribute('aria-label','Map starting person');const rootWrap=document.createElement('div');rootWrap.className='map-control';const rootLabel=document.createElement('label');rootLabel.textContent='Map starting person';rootWrap.append(rootLabel,mapRoot);scopeWrap.before(rootWrap);mapRoot.onchange=()=>{setMapRoot(mapRoot.value);scope.value='ancestors';mode.value='all';updateGenControls();render();fit();};
        const display=$('map-display-mode');display.add(new Option('Individual people','individual'));display.add(new Option('3D population columns','columns'));display.add(new Option('Territories','territories'));display.add(new Option('Spider Web','spider'));display.add(new Option('Surname lines','surnames'));const lineageWrap=document.createElement('div');lineageWrap.className='map-control';lineageWrap.hidden=true;const lineageDepth=document.createElement('select');for(const n of [1,2,3,4,5,6])lineageDepth.add(new Option('Surname branches through generation '+n,String(n)));lineageDepth.value='3';const lineageLegend=document.createElement('div');lineageLegend.style.cssText='max-height:240px;overflow:auto';lineageWrap.append(lineageDepth,lineageLegend);display.closest('.map-control')?.after(lineageWrap);if(!lineageWrap.isConnected)locate.before(lineageWrap);let hiddenLineages=new Set();lineageDepth.onchange=()=>{hiddenLineages.clear();drawLineages();};const centerWrap=document.createElement('label'),centerToggle=document.createElement('input');centerToggle.type='checkbox';centerWrap.append(centerToggle,document.createTextNode(' Show geographic center'));display.closest('.map-control')?.after(centerWrap);if(!centerWrap.isConnected)locate.before(centerWrap);centerToggle.onchange=()=>{if(state.map?.getLayer('facidra-center'))state.map.setLayoutProperty('facidra-center','visibility',centerToggle.checked?'visible':'none');};const spiderWrap=document.createElement('div');spiderWrap.className='map-control';spiderWrap.hidden=true;const spiderPoints=document.createElement('input');spiderPoints.type='checkbox';spiderPoints.checked=true;const spiderLabel=document.createElement('label');spiderLabel.append(spiderPoints,document.createTextNode(' Show individual locations'));const spiderTrend=document.createElement('select');spiderTrend.setAttribute('aria-label','Route generalization');for(const [v,t] of [['0','Individual connections'],['5','Local trends (5 km)'],['15','Regional trends (15 km)'],['40','Broad trends (40 km)']])spiderTrend.add(new Option(t,v));const spiderNote=document.createElement('small');spiderNote.textContent='Connections between recorded family locations, not documented travel routes.';const spiderArrows=document.createElement('input');spiderArrows.type='checkbox';const arrowLabel=document.createElement('label');arrowLabel.append(spiderArrows,document.createTextNode(' Flow arrows'));spiderArrows.onchange=()=>{if(spiderArrows.checked)spiderPoints.checked=false;drawSpider();updateMapMode();};spiderWrap.append(spiderLabel,spiderTrend,arrowLabel,spiderNote);display.closest('.map-control')?.after(spiderWrap);if(!spiderWrap.isConnected)locate.before(spiderWrap);spiderPoints.onchange=()=>updateMapMode();spiderTrend.onchange=()=>drawSpider();
        // Presentation preferences only; never save another copy of the people or locations.
        function setSelect(el,value,fallback){const next=String(value??fallback);el.value=[...el.options].some(o=>o.value===next)?next:fallback;}
        let presentationTimer=0,presentationDirty=false;
        function currentPresentation(){
            return {root:state.rootKey,display:display.value,columnLabels:columnLabelToggle.checked,scope:scope.value,mode:mode.value,from:from.value,to:to.value,branch:branchSelect.value,territory:territoryToggle.checked,gradient:gradientToggle.checked,heatBalance:Number(heatBalance.value),heatPoints:heatPoints.checked,spiderPoints:spiderPoints.checked,spiderTrend:spiderTrend.value,spiderArrows:spiderArrows.checked,centerVisible:centerToggle.checked,lineageDepth:lineageDepth.value,style:state.style};
        }
        function flushPresentation(){
            clearTimeout(presentationTimer);presentationTimer=0;
            if(!presentationDirty)return;presentationDirty=false;
            if(state.tree&&state.tree===options.snapshot().treeId)Promise.resolve(options.savePresentation?.(state.tree,currentPresentation())).catch(console.warn);
        }
        function queuePresentation(){
            if(!state.tree||!state.visible)return;presentationDirty=true;
            clearTimeout(presentationTimer);presentationTimer=setTimeout(flushPresentation,500);
        }
        function restorePresentation(v){
            v=v||{};
            setSelect(display,v.display,'points');columnLabelToggle.checked=v.columnLabels!==false;
            setSelect(scope,v.scope,'ancestors');setSelect(mode,v.mode,'all');
            const clampGeneration=(el,value,fallback)=>{const n=Number(value??fallback);el.value=String(Number.isFinite(n)?Math.min(Number(el.max),Math.max(Number(el.min),n)):fallback);};
            clampGeneration(from,v.from,from.min);clampGeneration(to,v.to,to.max);setSelect(branchSelect,v.branch,'0');
            territoryToggle.checked=!!v.territory;gradientToggle.checked=!!v.gradient;gradientLabel.hidden=!territoryToggle.checked;
            heatBalance.value=Number.isFinite(Number(v.heatBalance))?Math.max(0,Math.min(100,Number(v.heatBalance))):0;
            heatPoints.checked=v.heatPoints!==false;spiderPoints.checked=v.spiderPoints!==false;setSelect(spiderTrend,v.spiderTrend,'0');spiderArrows.checked=!!v.spiderArrows;
            centerToggle.checked=!!v.centerVisible;setSelect(lineageDepth,v.lineageDepth,'3');hiddenLineages.clear();
            const style=Object.hasOwn(STYLES,v.style)?v.style:'light';$('map-style').value=style;
            if(style!==state.style)$('map-style').onchange();
            updateHeatBalance();updateGenControls();updateMapMode(true);
        }
        const heatWrap=document.createElement('div');heatWrap.className='map-control';heatWrap.hidden=display.value!=='density';const heatLabel=document.createElement('label');heatLabel.textContent='Reduce dominant places';const heatBalance=document.createElement('input');heatBalance.type='range';heatBalance.min='0';heatBalance.max='100';heatBalance.value='0';heatBalance.setAttribute('aria-label','Reduce dominant places');const heatValue=document.createElement('small');heatValue.textContent='Off';const heatPoints=document.createElement('input');heatPoints.type='checkbox';heatPoints.checked=true;const heatPointsLabel=document.createElement('label');heatPointsLabel.append(heatPoints,document.createTextNode(' Show location points'));heatWrap.append(heatLabel,heatBalance,heatValue,heatPointsLabel);function updateHeatPoints(){if(display.value!=='density')return;for(const layer of ['facidra-births','facidra-deaths','facidra-marriages'])if(state.map?.getLayer(layer))state.map.setLayoutProperty(layer,'visibility',heatPoints.checked?'visible':'none');}heatPoints.onchange=updateHeatPoints;display.closest('.map-control')?.after(heatWrap);if(!heatWrap.isConnected)locate.before(heatWrap);function updateHeatBalance(){const strength=Number(heatBalance.value)/100;heatValue.textContent=strength?heatBalance.value+'% · balanced density':'Off · original density';for(const f of state.heat||[]){const ratio=f.properties.count/Math.max(1,state.heatPeak||1);f.properties.weight=Math.max(.06,Math.pow(ratio,.72-.52*strength));}state.map?.getSource('facidra-density')?.setData(fc(state.heat||[]));}heatBalance.oninput=updateHeatBalance;
        const branchWrap=document.createElement('div');branchWrap.className='map-control';branchWrap.hidden=true;
        const branchSelect=document.createElement('select');branchSelect.setAttribute('aria-label','Ancestral branches');for(const [v,n] of [['0','Total'],['1','Parents'],['2','Grandparents'],['3','Great-grandparents']])branchSelect.add(new Option(n,v));
        const territoryToggle=document.createElement('input');territoryToggle.type='checkbox';const territoryLabel=document.createElement('label');territoryLabel.style.cssText='display:flex;align-items:center;gap:6px;margin-top:8px';territoryLabel.append(territoryToggle,document.createTextNode(' Show estimated branch territories'));
        const gradientToggle=document.createElement('input');gradientToggle.type='checkbox';gradientToggle.checked=false;const gradientLabel=document.createElement('label');gradientLabel.style.cssText='display:flex;align-items:center;gap:6px;margin-top:6px';gradientLabel.append(gradientToggle,document.createTextNode(' Density-based color gradient'));const branchLegend=document.createElement('div');branchLegend.style.cssText='display:grid;gap:5px;margin:8px 0;font:12px system-ui';branchWrap.append(branchSelect,territoryLabel,gradientLabel,branchLegend);display.closest('.map-control')?.after(branchWrap);if(!branchWrap.isConnected)locate.before(branchWrap);
        const teamStats=document.createElement('div');teamStats.className='map-team-stats';teamStats.style.cssText='position:absolute;right:12px;top:12px;z-index:7;background:#fffffff2;border:1px solid #dce3e9;border-radius:8px;padding:10px 12px;color:#293e5b;font:12px system-ui;max-width:48%;max-height:42%;overflow:auto;box-shadow:0 2px 8px #0001';teamStats.hidden=true;mapEl.append(teamStats);let teamBranches=[],teamPeople=new Map();
        function updateTeamStats(){teamStats.hidden=!previewFlag('legend',['columns','territories'].includes(display.value))||!Number(branchSelect.value)||!teamBranches.length;if(teamStats.hidden)return;const areas=new Map();for(const f of state.territories||[]){let area=0;for(const polygon of f.geometry.coordinates){const ring=polygon[0],a=ring[0],b=ring[2];area+=Math.abs((b[0]-a[0])*111.2*Math.cos((a[1]+b[1])*Math.PI/360)*(b[1]-a[1])*111.2);}areas.set(f.properties.color,area);}const rows=teamBranches.map(b=>({...b,people:teamPeople.get(b.slot)?.size||0,area:areas.get(b.color)||0})).sort((a,b)=>b.people-a.people||b.area-a.area||a.slot-b.slot);const areaRanks=new Map([...rows].sort((a,b)=>b.area-a.area).map((b,i)=>[b.slot,i+1]));teamStats.replaceChildren();const title=document.createElement('strong');title.textContent='Ancestral branches';teamStats.append(title);for(const [i,b] of rows.entries()){const row=document.createElement('div');row.style.cssText='margin-top:8px;border-top:1px solid #e5e9ed;padding-top:6px';const heading=document.createElement('div');heading.style.cssText='font-weight:600;overflow-wrap:anywhere';const dot=document.createElement('span');dot.style.cssText='display:inline-block;width:9px;height:9px;border-radius:2px;margin-right:5px;background:'+b.color;heading.append(dot,document.createTextNode((i+1)+'. '+b.name));const detail=document.createElement('div');detail.style.cssText='font-size:11px;margin-top:3px;font-variant-numeric:tabular-nums';detail.textContent=b.people.toLocaleString('en-US')+' people'+(previewFlag('territories',territoryToggle.checked)?' · '+b.area.toLocaleString('en-US',{maximumFractionDigits:1})+' km² (#'+areaRanks.get(b.slot)+')':'');row.append(heading,detail);teamStats.append(row);}if(previewFlag('territories',territoryToggle.checked)){const note=document.createElement('small');note.style.cssText='display:block;margin-top:7px;color:#657080';note.textContent='Shared people and overlapping areas count in each branch.';teamStats.append(note);}}
        const branchColors=['#3569a4','#bc604e','#39917c','#b68b36','#8061a9','#cf7799','#548da0','#81744e'];
        function branchMembership(){
            const depth=Number(branchSelect.value),byId=state.graph?.byId,branches=[],members=new Map();if(!depth||!byId)return {branches,members};
            let roots=[{key:state.rootKey,slot:0}];for(let i=0;i<depth;i++)roots=roots.flatMap(({key,slot})=>{const p=byId.get(key);return [{key:p?.fatherId==null?null:id(p.fatherId),slot:slot*2},{key:p?.motherId==null?null:id(p.motherId),slot:slot*2+1}];});
            for(const {key,slot} of roots){if(key==null||!byId.has(key))continue;const color=branchColors[slot],branch={slot,color,name:options.personName(byId.get(key))};branches.push(branch);const seen=new Set(),q=[key];for(let i=0;i<q.length;i++){const k=q[i];if(seen.has(k)||k===state.rootKey)continue;seen.add(k);if(!members.has(k))members.set(k,new Set());members.get(k).add(slot);const p=byId.get(k);for(const parent of [p?.fatherId,p?.motherId])if(parent!=null&&!seen.has(id(parent)))q.push(id(parent));}}
            return {branches,members};
        }
        function updateBranchLegend(branches){branchLegend.replaceChildren();for(const b of branches){const row=document.createElement('div'),dot=document.createElement('span');dot.style.cssText='display:inline-block;width:10px;height:10px;border-radius:2px;margin-right:6px;background:'+b.color;row.append(dot,document.createTextNode(b.name));branchLegend.append(row);}if(branches.length){const note=document.createElement('small');note.textContent='Shared ancestors count in each branch. Overlapping colours indicate comparable local or regional evidence. Grey: outside selected branches.';branchLegend.append(note);}}
        // Sparse local influence raster: scatter each settlement's kernel only
        // into nearby cells, then merge adjacent same-colour cells into runs.
        let territoryCacheKey='',territoryCache=[],territoryRows=new Map(),territoryInputs=new Map(),territoryDepth='',territoryDirty=new Set(),territoryRuns=new Map();
        function branchTerritories(places){
            if(!(territoryToggle.checked||exportPreview&&(exportChecks.territories.checked||exportChecks.numbers.checked))||!Number(branchSelect.value)||!places.length)return [];
            const active=places.filter(p=>p.branchCounts?.size&&valid(p.c));
            const signature=JSON.stringify([branchSelect.value,...active.map(p=>[p.c.lon,p.c.lat,[...p.branchCounts].sort((a,b)=>a[0]-b[0])])]);
            if(signature===territoryCacheKey)return territoryCache;
            // Two scales: local evidence strongly follows settlements; broad
            // influence is weaker and must still have nearby spatial support.
            const step=.00075,rows=territoryRows,localAnchors=new Map(),nearAnchors=new Map(),dirty=territoryDirty;
            if(territoryDepth!==branchSelect.value){rows.clear();territoryInputs.clear();territoryRuns.clear();gradientRows.clear();dirty.clear();territoryDepth=branchSelect.value;}
            const next=new Map(),settlements=[],buckets=new Map(),linkCore=new Map(),bucketSize=.04,linkDistance=3.2;
            function addInput(key,lat,lon,weights,bridge=false){
                next.set(key,{lat,lon,weights,bridge,signature:JSON.stringify([lat,lon,weights,bridge])});
            }
            for(const p of active){
                const counts=[...p.branchCounts].filter(([,n])=>n>0).sort((a,b)=>a[0]-b[0]);if(!counts.length)continue;
                const lat=p.c.lat,lon=p.c.lon,key=String(placeKey(p)),total=counts.reduce((sum,[,n])=>sum+n,0);
                const weights=counts.map(([slot,count])=>[slot,Math.pow(count,.78),Math.sqrt(count)]);
                addInput('place:'+key,lat,lon,weights);
                const point={key,lat,lon,counts:new Map(counts),total};settlements.push(point);
                const bx=Math.floor(lon/bucketSize),by=Math.floor(lat/bucketSize),bucket=bx+','+by;
                if(!buckets.has(bucket))buckets.set(bucket,[]);buckets.get(bucket).push(point);
                // At a documented locality the smaller branch must not
                // vanish entirely. This is additive, not an exclusive override.
                const ax=Math.floor(lon/step),ay=Math.floor(lat/step),anchorKey=ax+','+ay;
                let anchor=localAnchors.get(anchorKey);if(!anchor)localAnchors.set(anchorKey,anchor=new Float32Array(8));
                for(const [slot,count] of counts)anchor[slot]+=count;
            }
            // Short corridors connect nearby documented settlements of the
            // same branch. They are weighted by the weaker end, not treated
            // as additional people, and never extend past the evidence.
            const linked=new Set();
            for(const p of settlements){
                const cos=Math.max(.08,Math.cos(p.lat*Math.PI/180)),bx=Math.floor(p.lon/bucketSize),by=Math.floor(p.lat/bucketSize),rangeX=Math.ceil(linkDistance/(111.2*cos*bucketSize))+1,rangeY=Math.ceil(linkDistance/(111.2*bucketSize))+1;
                const neighbours=[];
                for(let dy=-rangeY;dy<=rangeY;dy++)for(let dx=-rangeX;dx<=rangeX;dx++)for(const q of buckets.get((bx+dx)+','+(by+dy))||[]){
                    if(q===p)continue;const distance=km(p,q);if(distance>=.22&&distance<=linkDistance)neighbours.push({q,distance});
                }
                neighbours.sort((a,b)=>a.distance-b.distance||a.q.key.localeCompare(b.q.key));
                for(const [slot,count] of p.counts){
                    if(count/p.total<.35)continue;
                    let connected=0;
                    for(const {q,distance} of neighbours){
                        const other=q.counts.get(slot)||0;
                        if(!other||other/q.total<.35)continue;
                        // Do not lay a connection through an intervening
                        // settlement clearly belonging to a different branch.
                        const vx=(q.lon-p.lon)*cos,vy=q.lat-p.lat,len=vx*vx+vy*vy;
                        const blocked=neighbours.some(({q:r})=>{
                            if(r===q||r===p||(r.counts.get(slot)||0)>=r.total*.3)return false;
                            const rx=(r.lon-p.lon)*cos,ry=r.lat-p.lat,t=(rx*vx+ry*vy)/len;
                            return t>.12&&t<.88&&Math.hypot(rx-t*vx,ry-t*vy)*111.2<.38&&r.total>=Math.max(3,Math.min(count,other)*1.5);
                        });
                        if(blocked)continue;
                        const key=slot+':'+JSON.stringify([p.key,q.key].sort());connected++;
                        if(!linked.has(key)){
                            linked.add(key);const segments=Math.ceil(distance/.48),weight=.34*Math.pow(Math.min(count,other),.60),support=.30*Math.sqrt(Math.min(count,other));
                            // A narrow local continuity zone can overlap a large
                            // surrounding branch, but only where evidence is
                            // still competitive and the link avoids rival cores.
                            const samples=Math.ceil(distance/.14),width=Math.min(.32,.20+.035*Math.log1p(Math.min(count,other))),ry=Math.ceil(width/(111.2*step)),rx=Math.ceil(width/(111.2*cos*step));
                            for(let n=0;n<=samples;n++){
                                const t=n/samples,lx=p.lon+(q.lon-p.lon)*t,ly=p.lat+(q.lat-p.lat)*t,ax=Math.floor(lx/step),ay=Math.floor(ly/step);
                                for(let dy=-ry;dy<=ry;dy++)for(let dx=-rx;dx<=rx;dx++){
                                    if(Math.hypot(((ax+dx+.5)*step-lx)*111.2*cos,((ay+dy+.5)*step-ly)*111.2)>width)continue;
                                    const cell=(ax+dx)+','+(ay+dy);linkCore.set(cell,(linkCore.get(cell)||0)|(1<<slot));
                                }
                            }
                            for(let n=1;n<segments;n++){
                                const t=n/segments;
                                addInput('link:'+key+':'+n,p.lat+(q.lat-p.lat)*t,p.lon+(q.lon-p.lon)*t,[[slot,weight,support]],true);
                            }
                        }
                        if(connected>=2)break;
                    }
                }
            }
            function scatter(p,sign){
                const {lat,lon,weights,bridge}=p,cos=Math.max(.08,Math.cos(lat*Math.PI/180)),radius=bridge?1.25:4.5,dy=radius/111.2,dx=dy/cos;
                const minY=Math.floor((lat-dy)/step),maxY=Math.floor((lat+dy)/step),minX=Math.floor((lon-dx)/step),maxX=Math.floor((lon+dx)/step);
                const east2=[];for(let x=minX;x<=maxX;x++){const east=((x+.5)*step-lon)*111.2*cos;east2.push(east*east);}
                for(let y=minY;y<=maxY;y++){
                    const north=((y+.5)*step-lat)*111.2,north2=north*north;
                    if(north2>radius*radius)continue;
                    let row=rows.get(y);if(!row){if(sign<0)continue;rows.set(y,row=new Map());}dirty.add(y);
                    for(let x=minX;x<=maxX;x++){
                        const d2=north2+east2[x-minX];if(d2>radius*radius)continue;
                        const influence=bridge?Math.exp(-d2/(2*.48*.48)):1.1*Math.exp(-d2/(2*.65*.65))+.24*Math.exp(-d2/(2*1.55*1.55));
                        const support=bridge?Math.exp(-d2/(2*.50*.50)):Math.exp(-d2/(2*.92*.92));
                        if(influence<.002&&support<.002)continue;
                        let scores=row.get(x);if(!scores){if(sign<0)continue;row.set(x,scores=new Float64Array(16));}
                        for(const [slot,weight,localWeight] of weights){
                            scores[slot]=Math.max(0,scores[slot]+sign*weight*influence);
                            scores[slot+8]=Math.max(0,scores[slot+8]+sign*localWeight*support);
                        }
                        if(sign<0){let remaining=0;for(let k=0;k<16;k++)remaining+=scores[k];if(remaining<1e-8)row.delete(x);}
                    }
                }
            }
            for(const [key,p] of territoryInputs)if(next.get(key)?.signature!==p.signature)scatter(p,-1);
            for(const [key,p] of next)if(territoryInputs.get(key)?.signature!==p.signature)scatter(p,1);
            territoryInputs=next;
            for(const [key,anchor] of localAnchors){const [x,y]=key.split(',').map(Number);for(let dy=-3;dy<=3;dy++)for(let dx=-3;dx<=3;dx++){
                const d=dx*dx+dy*dy;if(d>9)continue;const k=(x+dx)+','+(y+dy),old=nearAnchors.get(k);if(!old||d<old.d)nearAnchors.set(k,{d,anchor});
            }}
            for(const y of dirty){
                const row=rows.get(y);if(!row?.size){territoryRuns.delete(y);gradientRows.delete(y);rows.delete(y);continue;}
                const polygons=Array.from({length:8},()=>[]),starts=Array(8).fill(null),ends=Array(8).fill(null),bands=Array(8).fill(0),gradient=Array.from({length:8},()=>Array.from({length:8},()=>[]));
                function flush(slot){if(starts[slot]===null)return;const a=starts[slot]*step,b=y*step,c=(ends[slot]+1)*step,d=(y+1)*step;polygons[slot].push([[[a,b],[c,b],[c,d],[a,d],[a,b]]]);starts[slot]=null;ends[slot]=null;}
                const gs=Array(8).fill(null),ge=Array(8).fill(null);
                function flushGradient(slot){if(gs[slot]===null)return;const a=gs[slot]*step,b=y*step,c=(ge[slot]+1)*step,d=(y+1)*step;gradient[slot][bands[slot]].push([[[a,b],[c,b],[c,d],[a,d],[a,b]]]);gs[slot]=null;}
                for(const [x,scores] of [...row].sort((a,b)=>a[0]-b[0])){
                    const cell=x+','+y,local=nearAnchors.get(cell)?.anchor,localBest=local?Math.max(...local):0,linkMask=linkCore.get(cell)||0;
                    let best=0,bestSupport=0;
                    for(let slot=0;slot<8;slot++){best=Math.max(best,scores[slot]+.45*scores[slot+8]);bestSupport=Math.max(bestSupport,scores[slot+8]);}
                    for(let slot=0;slot<8;slot++){
                        const support=scores[slot+8],strength=scores[slot]+.45*support;
                        // Reject extrapolated empty regions even if a branch
                        // happens to win there. Comparable evidence may overlap.
                        const supported=support>=.14&&strength>=.23;
                        const competitive=strength>=best*.68;
                        const localCluster=support>=.65&&support>=bestSupport*.82&&strength>=best*.48;
                        const documentedCore=localBest>0&&local[slot]>=localBest*.78&&support>=.25;
                        const connectedEvidence=!!(linkMask&(1<<slot))&&(strength>=best*.30||support>=bestSupport*.43)&&(!localBest||local[slot]>=localBest*.22);
                        const included=supported&&(competitive||localCluster||documentedCore||connectedEvidence);
                        if(!included){flush(slot);flushGradient(slot);continue;}
                        const opacity=Math.min(1,Math.log1p(strength)/Math.log(16)),band=Math.min(7,Math.floor(opacity*8));
                        if(gs[slot]!==null&&(band!==bands[slot]||x!==ge[slot]+1))flushGradient(slot);if(gs[slot]===null){gs[slot]=x;bands[slot]=band;}ge[slot]=x;
                        if(starts[slot]!==null&&x!==ends[slot]+1)flush(slot);if(starts[slot]===null)starts[slot]=x;ends[slot]=x;
                    }
                }
                for(let slot=0;slot<8;slot++){flush(slot);flushGradient(slot);}territoryRuns.set(y,polygons);gradientRows.set(y,gradient);
            }
            dirty.clear();const polygons=Array.from({length:8},()=>[]);for(const runs of territoryRuns.values())for(let slot=0;slot<8;slot++)for(const polygon of runs[slot])polygons[slot].push(polygon);
            territoryCacheKey=signature;territoryCache=polygons.flatMap((coordinates,slot)=>coordinates.length?[{type:'Feature',geometry:{type:'MultiPolygon',coordinates},properties:{color:branchColors[slot]}}]:[]);
            const combined=Array.from({length:8},()=>Array.from({length:8},()=>[]));for(const row of gradientRows.values())for(let slot=0;slot<8;slot++)for(let band=0;band<8;band++)for(const p of row[slot][band])combined[slot][band].push(p);
            gradientCache.set(territoryCache,combined.flatMap((bands,slot)=>bands.flatMap((coordinates,band)=>coordinates.length?[{type:'Feature',geometry:{type:'MultiPolygon',coordinates},properties:{color:branchColors[slot],opacity:[.018,.045,.085,.13,.19,.25,.32,.4][band]}}]:[])));return territoryCache;
        }
        let territoryPending=[],territoryTimer=0,territoryApplied=null,territoryFlashFrame=0,territoryShownPlaces=[];
        // Merge raster runs into continuous contours for display only.
        const exactContourCache=new WeakMap(), smoothCache=new WeakMap(), gradientCache=new WeakMap(), gradientRows=new Map();
        function territoryDisplay(features){const input=gradientToggle.checked?(gradientCache.get(features)||features):features;let result;try{result=smoothTerritories(input,gradientToggle.checked);}catch(e){console.warn('Territory contour fallback',e);result=input;}return result.map(f=>{const hex=f.properties.color,n=parseInt(hex.slice(1),16),alpha=f.properties.opacity??.24;return {...f,properties:{...f.properties,color:'rgba('+((n>>16)&255)+','+((n>>8)&255)+','+(n&255)+','+alpha+')'}};});}
        function smoothTerritories(features,exact=false){const cache=exact?exactContourCache:smoothCache;if(cache.has(features))return cache.get(features);const step=.00075;const output=features.map(f=>{const edges=new Map(),key=(x,y)=>x+','+y;function edge(x,y,u,v){const a=key(x,y),b=key(u,v),rev=b+'|'+a;if(edges.has(rev))edges.delete(rev);else edges.set(a+'|'+b,{a,b,x,y,u,v});}
            for(const p of f.geometry.coordinates){const a=p[0][0],b=p[0][2],x=Math.round(a[0]/step),y=Math.round(a[1]/step),z=Math.round(b[0]/step);for(let i=x;i<z;i++){edge(i,y,i+1,y);edge(i+1,y+1,i,y+1);}edge(z,y,z,y+1);edge(x,y+1,x,y);}
            const outgoing=new Map();for(const e of edges.values()){if(!outgoing.has(e.a))outgoing.set(e.a,[]);outgoing.get(e.a).push(e);}const used=new Set(),outer=[],holes=[];
            for(const first of edges.values()){if(used.has(first))continue;let e=first,ring=[],closed=false;while(e&&!used.has(e)){used.add(e);ring.push([e.x,e.y]);if(e.b===first.a){closed=true;break;}const dx=e.u-e.x,dy=e.v-e.y;e=(outgoing.get(e.b)||[]).filter(n=>!used.has(n)).sort((a,b)=>{const turn=n=>Math.atan2(dx*(n.v-n.y)-dy*(n.u-n.x),dx*(n.u-n.x)+dy*(n.v-n.y));return turn(b)-turn(a);})[0];}if(!closed||ring.length<4)continue;let area=0;for(let i=0;i<ring.length;i++){const a=ring[i],b=ring[(i+1)%ring.length];area+=a[0]*b[1]-b[0]*a[1];}const simplified=ring.filter((p,i)=>{const a=ring[(i+ring.length-1)%ring.length],b=ring[(i+1)%ring.length];return (p[0]-a[0])*(b[1]-p[1])!==(p[1]-a[1])*(b[0]-p[0]);});if(simplified.length<3)continue;if(exact){const contour=simplified.map(p=>[p[0]*step,p[1]*step]);contour.push(contour[0]);(area>0?outer:holes).push(contour);continue;}// Simplify at a larger visual scale before rounding, without changing the calculation grid.
            function simplifyLine(points,tolerance){if(points.length<=2)return points;const a=points[0],b=points.at(-1),dx=b[0]-a[0],dy=b[1]-a[1],den=dx*dx+dy*dy;let best=0,index=0;for(let i=1;i<points.length-1;i++){const p=points[i],t=den?Math.max(0,Math.min(1,((p[0]-a[0])*dx+(p[1]-a[1])*dy)/den)):0,d=(p[0]-a[0]-t*dx)**2+(p[1]-a[1]-t*dy)**2;if(d>best){best=d;index=i;}}if(best<=tolerance*tolerance)return [a,b];return simplifyLine(points.slice(0,index+1),tolerance).slice(0,-1).concat(simplifyLine(points.slice(index),tolerance));}
            const origin=simplified[0];let split=1;for(let i=2;i<simplified.length;i++)if((simplified[i][0]-origin[0])**2+(simplified[i][1]-origin[1])**2>(simplified[split][0]-origin[0])**2+(simplified[split][1]-origin[1])**2)split=i;const reduced=simplifyLine(simplified.slice(0,split+1),1.25).slice(0,-1).concat(simplifyLine(simplified.slice(split).concat([origin]),1.25).slice(0,-1));const contour=reduced.length>=4?reduced:simplified;
            const rounded=[];for(let i=0;i<contour.length;i++){const a=contour[i],b=contour[(i+1)%contour.length];rounded.push([(a[0]*.75+b[0]*.25)*step,(a[1]*.75+b[1]*.25)*step],[(a[0]*.25+b[0]*.75)*step,(a[1]*.25+b[1]*.75)*step]);}rounded.push(rounded[0]);(area>0?outer:holes).push(rounded);}
            function contains(r,p){let inside=false;for(let i=0,j=r.length-1;i<r.length;j=i++){const a=r[i],b=r[j];if((a[1]>p[1])!==(b[1]>p[1])&&p[0]<(b[0]-a[0])*(p[1]-a[1])/(b[1]-a[1])+a[0])inside=!inside;}return inside;}const polygons=outer.map(r=>[r]);for(const h of holes){const p=polygons.find(p=>contains(p[0],h[0]));if(p)p.push(h);}return {...f,geometry:{type:'MultiPolygon',coordinates:polygons.length?polygons:f.geometry.coordinates}};});cache.set(features,output);return output;}
        function flashTerritoryChanges(before,after){const map=state.map,source=map?.getSource('facidra-territory-flash');if(!source)return;const old=new Set();for(const f of before||[])for(const polygon of f.geometry.coordinates)old.add(f.properties.color+JSON.stringify(polygon));let area=0;for(const f of after)for(const p of f.geometry.coordinates){if(old.has(f.properties.color+JSON.stringify(p)))continue;const a=p[0][0],b=p[0][2];area+=Math.abs((b[0]-a[0])*111.2*Math.cos((a[1]+b[1])*Math.PI/360)*(b[1]-a[1])*111.2);}if(area>=.35)territoryShiftSound();cancelAnimationFrame(territoryFlashFrame);source.setData(fc(smoothTerritories(before)));const start=performance.now();function fade(now){const t=Math.min(1,(now-start)/260);if(!map.getLayer('facidra-territory-flash'))return;map.setPaintProperty('facidra-territory-flash','fill-opacity',.24*(1-t));if(t<1)territoryFlashFrame=requestAnimationFrame(fade);else source.setData(fc([]));}territoryFlashFrame=requestAnimationFrame(fade);}
        function applyTerritories(places,flash=true){const result=branchTerritories(places),source=state.map?.getSource('facidra-branch-territories');if(source&&territoryApplied!==result){if(flash&&territoryApplied)try{flashTerritoryChanges(territoryApplied,result);}catch(e){console.warn('Territory transition skipped',e);}source.setData(fc(territoryDisplay(result)));territoryApplied=result;}state.territories=result;territoryShownPlaces=places;updateTeamStats();const labels=teamBranches.flatMap(b=>{const candidates=places.filter(p=>p.branchCounts?.get(b.slot)).sort((a,c)=>c.branchCounts.get(b.slot)-a.branchCounts.get(b.slot));const p=candidates[0];return p?[{type:'Feature',geometry:{type:'Point',coordinates:[p.c.lon,p.c.lat]},properties:{number:String(teamPeople.get(b.slot)?.size||0),color:b.color}}]:[];});state.map?.getSource('facidra-territory-numbers')?.setData(fc(labels));}
        function arrivalTerritorySteps(key,next){const old=territoryShownPlaces.find(p=>placeKey(p)===key),people=new Set(old?.people||[]),counts=new Map(old?.branchCounts||[]),added=[...next.people].filter(person=>!people.has(person));return {length:added.length,step(i){if(!territoryToggle.checked||!Number(branchSelect.value))return;const person=added[i];if(person===undefined)return;people.add(person);for(const slot of next.personBranches?.get(person)||[])counts.set(slot,(counts.get(slot)||0)+1);const partial={...next,people:new Set(people),branchCounts:new Map(counts)};applyTerritories(territoryShownPlaces.filter(p=>placeKey(p)!==key).concat(partial));}};}
        function scheduleTerritories(places){territoryPending=places;if(!(territoryToggle.checked||exportPreview&&(exportChecks.territories.checked||exportChecks.numbers.checked))||!Number(branchSelect.value)){clearTimeout(territoryTimer);territoryTimer=0;state.territories=[];territoryApplied=null;state.map?.getSource('facidra-branch-territories')?.setData(fc([]));return;}if(territoryTimer)return;territoryTimer=setTimeout(()=>{territoryTimer=0;if(playing&&(touring||queue.size))return;try{applyTerritories(territoryPending);}catch(e){console.warn('Territory update failed',e);}},180);}
        branchSelect.onchange=()=>{stopTour(false);render();};territoryToggle.onchange=()=>{gradientLabel.hidden=!territoryToggle.checked;render();};gradientToggle.onchange=()=>{const result=state.territories||[];state.map?.getSource('facidra-branch-territories')?.setData(fc(territoryDisplay(result)));};
        const exportButton=document.createElement('button');exportButton.type='button';exportButton.className='secondary';exportButton.textContent='Export map (PNG)';searchActions.after(exportButton);
        const exportPanel=document.createElement('div');exportPanel.hidden=true;exportPanel.style.cssText='padding:10px;border:1px solid #dce3e9;border-radius:8px;margin:6px 0;display:grid;gap:6px';exportPanel.style.display='none';exportButton.after(exportPanel);
        const exportChecks={};for(const [key,title,checked] of [['columns','3D columns',true],['territories','Territories',true],['labels','Place names and counts',true],['numbers','Branch population numbers',false],['legend','Branch legend',true],['ranking','Top places ranking',true],['people','Selected place – people list',false],['info','Map title and information',true]]){
            const l=document.createElement('label'),c=document.createElement('input');c.type='checkbox';c.checked=checked;exportChecks[key]=c;l.style.cssText='display:flex;align-items:center;gap:6px';l.append(c,document.createTextNode(title));exportPanel.append(l);c.onchange=()=>{if(exportPreview)refreshExportPreview();};
        }
        const exportPeopleNote=document.createElement('small');exportPeopleNote.textContent='Select a column to include its people list. The first rows that fit in the fixed-size export are included.';exportPanel.append(exportPeopleNote);
        const exportInfo=document.createElement('div'),exportInfoTitle=document.createElement('strong'),exportInfoMeta=document.createElement('small');
        exportInfo.hidden=true;exportInfo.className='map-export-info';exportInfo.style.cssText='position:absolute;left:12px;top:12px;z-index:6;box-sizing:border-box;max-width:min(320px,47%);background:#fffffff5;border:1px solid #dce3e9;border-top:2px solid #344d68;border-radius:3px;padding:7px 9px;color:#293e5b;pointer-events:none';
        exportInfoTitle.style.cssText='display:block;font:600 15px/1.2 Georgia,serif';exportInfoMeta.style.cssText='display:block;margin-top:3px;color:#526376;font:10px/1.25 system-ui';
        exportInfo.append(exportInfoTitle,exportInfoMeta);mapEl.append(exportInfo);
        const exportTitles={points:'Spatial distribution of vital events',density:'Spatial concentration of family origins',individual:'Geographic distribution of individuals',columns:'Geographic distribution of family population',territories:'Estimated spatial influence of family branches',spider:'Intergenerational geographic connections',surnames:'Geographic distribution of patrilineal descent'};
        function layoutMapOverlays(){
            const peopleVisible=!columnPeoplePanel.hidden,rankingVisible=!leaderboard.hidden,infoVisible=!exportInfo.hidden;
            leaderboard.style.maxHeight=peopleVisible?'29%':'42%';
            columnPeoplePanel.style.maxHeight=rankingVisible?'calc(66% - 32px)':'calc(100% - 48px)';
            teamStats.style.right=peopleVisible?'auto':'12px';teamStats.style.left=peopleVisible?'12px':'auto';teamStats.style.maxWidth=peopleVisible?'40%':'48%';
            teamStats.style.top=peopleVisible&&infoVisible?(24+exportInfo.offsetHeight)+'px':'12px';
        }
        function updateExportInfo(){
            exportInfo.hidden=!exportPreview||!exportChecks.info.checked||!!mapEl.dataset.exportCapture;if(!exportInfo.hidden){
                const root=state.graph?.byId.get(state.rootKey),events=state.items.filter(e=>passes(e.person.id)&&e.result&&valid(e.result.candidate));
                exportInfoTitle.textContent=exportTitles[display.value]||'Family map';
                exportInfoMeta.textContent=[root?name(root):null,new Set(events.map(e=>id(e.person.id))).size.toLocaleString('en-US')+' geocoded individuals'].filter(Boolean).join(' · ');
            }
            layoutMapOverlays();
        }
        function applyPreviewLayers(){
            if(!exportPreview||!state.map)return;
            const map=state.map,set=(layer,visible)=>{if(map.getLayer(layer))map.setLayoutProperty(layer,'visibility',visible?'visible':'none');};
            for(const [layer,key] of Object.entries({'facidra-population-columns':'columns','facidra-branch-territories':'territories','facidra-territory-numbers':'numbers'}))set(layer,exportChecks[key].checked);
            set('facidra-territory-flash',false);
            if(exportChecks.territories.checked&&!exportChecks.columns.checked)for(const layer of ['facidra-births','facidra-deaths','facidra-marriages','facidra-life-lines','facidra-individual-dots','facidra-heatmap'])set(layer,false);
        }
        function refreshExportPreview(){
            updateMapMode(true);scheduleTerritories(state.columnRanking||[]);applyPreviewLayers();updateColumnLabels();updateColumnPeople();updateExportInfo();state.map?.triggerRepaint();
        }
        function setExportPreview(open){
            if(exportPreview===open)return;
            if(open){
                const columns=display.value==='columns',territories=display.value==='territories';
                exportChecks.columns.checked=columns;exportChecks.territories.checked=!!territoryToggle.checked&&(columns||territories);exportChecks.numbers.checked=territories;
                exportChecks.labels.checked=columns&&columnLabelToggle.checked;exportChecks.legend.checked=(columns||territories)&&!!Number(branchSelect.value);exportChecks.ranking.checked=columns;
                exportChecks.people.checked=columnPeopleOpen&&!!selectedColumn();
                stopTour(false);
            }
            exportPreview=open;exportPanel.hidden=!open;exportPanel.style.display=open?'grid':'none';exportButton.textContent=open?'Close export preview':'Export map (PNG)';
            refreshExportPreview();
        }
        const download=document.createElement('button');download.type='button';download.textContent='Download PNG · 2880 × 1800';exportPanel.append(download);exportButton.onclick=()=>setExportPreview(!exportPreview);
        const exportStatus=document.createElement('div');exportStatus.hidden=true;exportStatus.setAttribute('role','status');exportStatus.setAttribute('aria-live','polite');exportStatus.style.cssText='font:12px/1.35 system-ui;color:#526376;overflow-wrap:anywhere;padding:2px 0';exportPanel.append(exportStatus);
        const exportRecovery=document.createElement('div');exportRecovery.hidden=true;exportRecovery.style.cssText='display:flex;gap:12px;flex-wrap:wrap;font:600 12px system-ui';exportPanel.append(exportRecovery);
        let lastExportUrl=null,lastExportDialog=null,lastArchiveId=null;
        function setExportStatus(message,error=false){exportStatus.hidden=!message;exportStatus.textContent=message;exportStatus.style.color=error?'#a43333':'#526376';}
        function pngBlob(canvas){
            return new Promise((resolve,reject)=>{
                try{
                    if(!canvas.toBlob)throw Error('PNG creation is not supported by this browser.');
                    const timeout=setTimeout(()=>reject(Error('PNG creation timed out. Please close other tabs and retry.')),20000);
                    canvas.toBlob(blob=>{clearTimeout(timeout);if(blob&&blob.size>0)resolve(blob);else reject(Error('PNG creation failed. Please retry the export.'));},'image/png');
                }catch(error){reject(error);}
            });
        }
        // File creation can take longer than a browser's user-activation
        // window. Keep actual visible links for a fresh tap, including iOS.
        function presentExport(blob,filename){
            if(lastExportDialog){try{lastExportDialog.close();}catch{}lastExportDialog.remove();}
            if(lastExportUrl)URL.revokeObjectURL(lastExportUrl);
            const url=URL.createObjectURL(blob);lastExportUrl=url;
            exportRecovery.replaceChildren();exportRecovery.hidden=false;
            const recoverySave=document.createElement('a');recoverySave.href=url;recoverySave.download=filename;recoverySave.textContent='Download last export';recoverySave.style.color='#293e5b';
            const recoveryOpen=document.createElement('a');recoveryOpen.href=url;recoveryOpen.target='_blank';recoveryOpen.rel='noopener';recoveryOpen.textContent='Open image';recoveryOpen.style.color='#293e5b';exportRecovery.append(recoverySave,recoveryOpen);
            const dialog=document.createElement('dialog');lastExportDialog=dialog;
            dialog.setAttribute('aria-label','Map export ready');
            dialog.style.cssText='box-sizing:border-box;width:min(760px,calc(100vw - 24px));max-width:calc(100vw - 24px);max-height:calc(100vh - 28px);max-height:calc(100dvh - 28px);overflow:auto;padding:16px;border:1px solid #dce3e9;border-radius:8px;color:#293e5b;background:#fff;box-shadow:0 12px 48px #17263b42;font:13px/1.4 system-ui;z-index:100001';
            const top=document.createElement('div');top.style.cssText='display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:8px';
            const title=document.createElement('strong');title.textContent='Map export ready';title.style.cssText='font:600 16px system-ui';
            const close=document.createElement('button');close.type='button';close.textContent='×';close.setAttribute('aria-label','Close export');close.style.cssText='border:0;background:transparent;color:#293e5b;font:24px/1 system-ui;min-width:32px;min-height:32px;cursor:pointer;padding:0';top.append(title,close);
            const details=document.createElement('div');details.textContent='2880 × 1800 px · PNG · '+(blob.size/1048576).toFixed(2)+' MB';details.style.cssText='font:12px system-ui;color:#647383;margin-bottom:10px';
            const img=document.createElement('img');img.src=url;img.alt='Exported family map';img.draggable=false;img.style.cssText='display:block;width:100%;height:auto;max-height:48vh;max-height:48dvh;object-fit:contain;background:#eef0f2;border:1px solid #dce3e9;border-radius:3px;box-sizing:border-box;-webkit-touch-callout:default;user-select:auto';
            const actions=document.createElement('div');actions.style.cssText='display:flex;gap:8px;flex-wrap:wrap;margin-top:12px';
            const buttonStyle='box-sizing:border-box;padding:10px 12px;min-height:40px;border:1px solid #cbd4df;border-radius:6px;color:#293e5b;background:white;font:600 13px/1.2 system-ui;cursor:pointer;text-decoration:none;display:inline-flex;align-items:center;justify-content:center;flex:1 1 125px';
            const save=document.createElement('a');save.href=url;save.download=filename;save.textContent='Download PNG';save.style.cssText=buttonStyle+';color:white;background:#293e5b;border-color:#293e5b';actions.append(save);
            const open=document.createElement('a');open.href=url;open.target='_blank';open.rel='noopener';open.textContent='Open image';open.style.cssText=buttonStyle;actions.append(open);
            const note=document.createElement('div');note.style.cssText='margin-top:8px;color:#647383;font:12px/1.4 system-ui';
            note.textContent='If a download is blocked, open the image or press and hold it to save it.';
            try{
                const file=new File([blob],filename,{type:'image/png'});
                if(navigator.share&&(!navigator.canShare||navigator.canShare({files:[file]}))){
                    const share=document.createElement('button');share.type='button';share.textContent='Share / Save';share.style.cssText=buttonStyle;actions.append(share);
                    share.onclick=()=>{try{navigator.share({files:[file]}).catch(error=>{if(error?.name!=='AbortError')note.textContent='Sharing was blocked. Use Download PNG or Open image instead.';});}catch{note.textContent='Sharing is unavailable. Use Download PNG or Open image instead.';}};
                }
            }catch{}
            dialog.append(top,details,img,actions,note);document.body.append(dialog);
            const dismiss=()=>{if(dialog.open&&dialog.close)dialog.close();else dialog.remove();if(lastExportDialog===dialog)lastExportDialog=null;};
            close.onclick=dismiss;dialog.addEventListener('close',()=>{dialog.remove();if(lastExportDialog===dialog)lastExportDialog=null;},{once:true});
            try{dialog.showModal();}catch{dialog.setAttribute('open','');dialog.style.cssText+=';position:fixed;inset:0;margin:auto';}
            // Desktop keeps its original one-click behavior. The result remains
            // available even if the automatic save is blocked.
            const touchDevice=/Android|iPhone|iPad|iPod/i.test(navigator.userAgent)||(navigator.platform==='MacIntel'&&navigator.maxTouchPoints>1);
            if(!touchDevice){try{save.click();}catch{}}
        }
        window.addEventListener('pagehide',event=>{if(!event.persisted&&lastExportUrl){URL.revokeObjectURL(lastExportUrl);lastExportUrl=null;}});
        // Export at fixed logical dimensions, not the responsive viewer size.
        // Reuse the existing WebGL renderer rather than creating a second context.
        const exportCss=document.createElement('style');exportCss.textContent=`
#family-map[data-export-capture] .map-column-ranking,#family-map[data-export-capture] .map-team-stats{box-sizing:border-box!important;width:204px!important;max-width:204px!important;padding:7px 8px!important;border-radius:4px!important;font:10px/1.2 system-ui!important;box-shadow:none!important;}
#family-map[data-export-capture] .map-column-ranking>strong{font:600 11px/1.2 system-ui!important;margin-bottom:4px!important;}
#family-map[data-export-capture] .map-column-ranking>div{padding:3px 0!important;gap:4px!important;}
#family-map[data-export-capture] .map-column-ranking>div>*{font-size:10px!important;}
#family-map[data-export-capture] .map-team-stats>strong{font:600 11px/1.2 system-ui!important;}
#family-map[data-export-capture] .map-team-stats>div{margin-top:4px!important;padding-top:3px!important;}
#family-map[data-export-capture] .map-team-stats>div>div{font-size:10px!important;margin-top:1px!important;}
#family-map[data-export-capture] .map-team-stats>small{font:9px/1.2 system-ui!important;margin-top:4px!important;}
#family-map[data-export-capture] .map-column-labels>div{font:600 10px/1.2 system-ui!important;padding:2px 5px!important;border-radius:3px!important;}
#family-map[data-export-capture] .map-column-people{width:230px!important;max-width:230px!important;padding:5px 7px!important;font:10px/1.2 system-ui!important;box-shadow:none!important;}
#family-map[data-export-capture] .map-column-people strong{font:600 10px/1.2 system-ui!important;}
#family-map[data-export-capture] .map-column-people>div:first-child>strong{font:600 12px/1.2 Georgia,serif!important;}
#family-map[data-export-capture] .map-column-people small{font:9px/1.2 system-ui!important;}
#family-map[data-export-capture] .map-column-people button{padding:2px 0!important;font-size:10px!important;min-height:0!important;}
#family-map[data-export-capture] .map-column-people>div:first-child>button,#family-map[data-export-capture] .map-column-selection button{display:none!important;}
#family-map[data-export-capture] .map-column-selection{font:10px system-ui!important;padding:4px 6px!important;max-width:190px!important;box-shadow:none!important;}
#family-map[data-export-capture] .map-column-selection>strong{font:600 12px/1.2 Georgia,serif!important;}
#family-map[data-export-capture] .map-column-selection span{font:10px system-ui!important;}
`;document.head.append(exportCss);
        function exportAutoCamera(map,w,h,camera){
            const auto=lastAutoFit;
            if(!auto||auto.tree!==state.tree||Math.abs(auto.zoom-camera.zoom)>.001||Math.abs(auto.center.lng-camera.center.lng)>.00001||Math.abs(auto.center.lat-camera.center.lat)>.00001)return camera;
            if(auto.kind==='ancestors'){
                const view=ancestorFitCamera(w,h);
                return view?{...camera,...view}:camera;
            }
            if(auto.kind==='all'&&state.points?.length){
                const bounds=new state.lib.LngLatBounds();for(const p of state.points)bounds.extend(p.geometry.coordinates);
                const view=map.cameraForBounds(bounds,{padding:48,maxZoom:12,bearing:camera.bearing});
                if(view)return {...camera,center:view.center,zoom:view.zoom};
            }
            return camera;
        }
        download.onclick=async()=>{
            const map=state.map;if(!exportPreview||download.disabled)return;if(!map){setExportStatus('The map is not ready yet. Please wait for it to load.',true);return;}download.disabled=true;setExportStatus('Preparing map…');
            const originalStyle=mapEl.getAttribute('style'),originalRatio=map.getPixelRatio?.()||window.devicePixelRatio||1;
            const originalScroll=columnPeopleList.scrollTop,rankingScroll=leaderboard.scrollTop,legendScroll=teamStats.scrollTop;
            map.stop();const camera={center:map.getCenter(),zoom:map.getZoom(),pitch:map.getPitch(),bearing:map.getBearing(),padding:map.getPadding?.()};
            const withHeader=exportChecks.info.checked,headerOffset=withHeader?EXPORT_HEADER:0,w=EXPORT_WIDTH,h=EXPORT_HEIGHT-headerOffset,scale=EXPORT_SCALE;
            let out=null,blob=null,filename='',failure=null;
            const archive=options.saveExport&&options.exportOwner?.()?{id:crypto.randomUUID(),owner:options.exportOwner()}:null;lastArchiveId=archive?.id||null;
            const shield=document.createElement('div');shield.setAttribute('role','status');shield.textContent='Preparing high-resolution export…';shield.style.cssText='position:fixed;inset:0;z-index:99999;background:#fff;display:grid;place-items:center;color:#293e5b;font:600 14px system-ui;cursor:wait';document.body.append(shield);
            try{
                mapEl.dataset.exportCapture='true';
                Object.assign(mapEl.style,{position:'fixed',left:'0',top:'0',right:'auto',bottom:'auto',width:w+'px',height:h+'px',minWidth:w+'px',minHeight:h+'px',maxWidth:'none',maxHeight:'none',transform:'none'});
                map.resize();map.setPixelRatio?.(scale);
                map.jumpTo({...exportAutoCamera(map,w,h,camera),padding:{top:0,bottom:0,left:0,right:0}});
                applyPreviewLayers();
                if((exportChecks.territories.checked||exportChecks.numbers.checked)&&Number(branchSelect.value))applyTerritories(state.columnRanking||[],false);
                updateColumnLabels();updateColumnPeople();updateExportInfo();
                leaderboard.scrollTop=0;teamStats.scrollTop=0;columnPeopleList.scrollTop=0;
                // Wait for the newly visible map tiles and data layers, not just
                // the first frame after resize. Never export an empty loading frame.
                await new Promise((resolve,reject)=>{
                    let settled=false;const finish=error=>{if(settled)return;settled=true;clearTimeout(timer);map.off('idle',idle);error?reject(error):resolve();};
                    const idle=()=>finish();const timer=setTimeout(()=>map.areTilesLoaded?.()?finish():finish(Error('Map tiles are still loading. Please retry export.')),12000);
                    map.once('idle',idle);map.triggerRepaint();
                });
                if(!exportPreview||state.map!==map)throw Error('Export was cancelled. Open the export panel and retry.');
                updateColumnLabels();updateColumnPeople();updateExportInfo();
                const base=map.getCanvas();if(!base.width||!base.height)throw Error('Map canvas is not ready. Retry after the map loads.');
                out=document.createElement('canvas');out.width=w*scale;out.height=EXPORT_HEIGHT*scale;const ctx=out.getContext('2d');if(!ctx)throw Error('Not enough graphics memory to export the map. Close other browser tabs and retry.');
                ctx.drawImage(base,0,headerOffset*scale,w*scale,h*scale);
                const mapBox=mapEl.getBoundingClientRect();ctx.scale(scale,scale);ctx.translate(0,headerOffset);
                const bounds=el=>{const r=el.getBoundingClientRect();return {x:r.left-mapBox.left,y:r.top-mapBox.top,w:r.width,h:r.height};};
                function clipRect(r){ctx.beginPath();ctx.rect(r.x,r.y,r.w,r.h);ctx.clip();}
                function drawBox(el){const b=bounds(el),style=getComputedStyle(el);ctx.beginPath();if(ctx.roundRect)ctx.roundRect(b.x,b.y,b.w,b.h,Math.max(0,parseFloat(style.borderRadius)||0));else ctx.rect(b.x,b.y,b.w,b.h);ctx.fillStyle=style.backgroundColor||'#fff';ctx.fill();ctx.strokeStyle=style.borderTopColor||'#dce3e9';ctx.lineWidth=1;ctx.stroke();ctx.clip();if(parseFloat(style.borderTopWidth)>1){ctx.fillStyle=style.borderTopColor;ctx.fillRect(b.x,b.y,b.w,parseFloat(style.borderTopWidth));}return b;}
                function drawText(el,pad=0){
                    if(!el||!el.textContent)return;const b=bounds(el),style=getComputedStyle(el),width=Math.max(0,b.w-pad);if(!width||!b.h)return;
                    ctx.save();clipRect(b);ctx.font=style.fontWeight+' '+style.fontSize+' '+style.fontFamily;ctx.fillStyle=style.color;ctx.textBaseline='middle';
                    const lineHeight=parseFloat(style.lineHeight)||parseFloat(style.fontSize)*1.25,words=el.textContent.trim().split(/\s+/),lines=[];
                    if(style.whiteSpace==='nowrap'||style.textOverflow==='ellipsis'){let value=el.textContent;if(ctx.measureText(value).width>width){while(value.length&&ctx.measureText(value+'…').width>width)value=value.slice(0,-1);value+='…';}lines.push(value);}
                    else{let line='';for(const word of words){const next=line?line+' '+word:word;if(line&&ctx.measureText(next).width>width){lines.push(line);line=word;}else line=next;}if(line)lines.push(line);}
                    const top=b.y+Math.max(0,(b.h-lines.length*lineHeight)/2);
                    for(let n=0;n<lines.length;n++)ctx.fillText(lines[n],b.x+pad,top+(n+.5)*lineHeight,width);ctx.restore();
                }
                function drawRowRule(row){const r=bounds(row);ctx.strokeStyle=getComputedStyle(row).borderTopColor||'#e0e5eb';ctx.lineWidth=1;ctx.beginPath();ctx.moveTo(r.x,r.y+.5);ctx.lineTo(r.x+r.w,r.y+.5);ctx.stroke();}
                function drawLabels(){
                    if(columnLabels.hidden)return;
                    const svg=columnLabels.querySelector('svg');if(svg)for(const line of svg.querySelectorAll('line')){ctx.strokeStyle=line.getAttribute('stroke')||'#657080';ctx.lineWidth=1;ctx.beginPath();ctx.moveTo(Number(line.getAttribute('x1')),Number(line.getAttribute('y1')));ctx.lineTo(Number(line.getAttribute('x2')),Number(line.getAttribute('y2')));ctx.stroke();}
                    for(const tag of columnLabels.querySelectorAll(':scope > div')){ctx.save();drawBox(tag);const b=bounds(tag);ctx.font='600 10px system-ui';ctx.fillStyle='#293e5b';ctx.textBaseline='middle';ctx.fillText(tag.textContent,b.x+5,b.y+b.h/2,b.w-10);ctx.restore();}
                }
                function drawRanking(){
                    if(leaderboard.hidden)return;ctx.save();drawBox(leaderboard);drawText(leaderboard.firstElementChild);
                    for(const row of [...leaderboard.children].slice(1)){drawRowRule(row);for(const child of row.children)drawText(child);}
                    ctx.restore();
                }
                function drawLegend(){
                    if(teamStats.hidden)return;ctx.save();drawBox(teamStats);drawText(teamStats.firstElementChild);
                    for(const row of [...teamStats.children].slice(1)){if(row.tagName==='SMALL'){drawText(row);continue;}drawRowRule(row);const heading=row.firstElementChild,dot=heading?.firstElementChild;if(dot){const b=bounds(dot);ctx.fillStyle=getComputedStyle(dot).backgroundColor;ctx.fillRect(b.x,b.y,b.w,b.h);}drawText(heading,dot?14:0);drawText(row.lastElementChild);}
                    ctx.restore();
                }
                function drawSelectedLabel(){
                    if(selectedColumnTag.hidden)return;ctx.save();drawBox(selectedColumnTag);drawText(selectedColumnText);drawText(selectedColumnCount);ctx.restore();
                }
                function drawPeople(){
                    if(columnPeoplePanel.hidden)return;ctx.save();drawBox(columnPeoplePanel);drawText(columnPeopleTitle);drawText(columnPeopleCount);
                    ctx.save();clipRect(bounds(columnPeopleList));
                    for(const row of columnPeopleList.children){drawRowRule(row);for(const child of row.children)drawText(child);}
                    ctx.restore();ctx.restore();
                }
                if(exportChecks.labels.checked)drawLabels();
                if(exportChecks.ranking.checked)drawRanking();
                if(exportChecks.legend.checked)drawLegend();
                if(exportChecks.labels.checked)drawSelectedLabel();
                if(exportChecks.people.checked)drawPeople();
                ctx.font='10px system-ui';ctx.fillStyle='#fffffff2';ctx.fillRect(0,h-16,w,16);ctx.fillStyle='#293e5b';ctx.fillText(state.style==='satellite'?SATELLITE_ATTRIBUTION:'© OpenStreetMap contributors · OpenFreeMap',5,h-5,w-10);const rootPerson=state.graph?.byId.get(state.rootKey),exportName=(rootPerson?options.personName(rootPerson):'Family map').replace(/[<>:"/\\|?*\x00-\x1f]/g,'-').trim()||'Family map',exportBranch=({'0':'Ancestors','1':'Parents','2':'Grandparents','3':'Great Grandparents'})[branchSelect.value]||'Ancestors';const exportMode=({points:'Birth, death and marriage places',density:'Heatmap',individual:'Individual people',columns:'3D population columns',territories:'Territories',spider:spiderArrows.checked?'Spider Web - Flow arrows':'Spider Web',surnames:'Surname lines'})[display.value]||'Map';
            const generationLabel=mode.value==='all'?'All generations':mode.value==='exact'?'Generation '+from.value:'Generations '+Math.min(Number(from.value),Number(to.value))+'–'+Math.max(Number(from.value),Number(to.value));
            const branchLabel=['columns','territories'].includes(display.value)?exportBranch:'';
            const filtered=state.items.filter(e=>passes(e.person.id)&&e.result&&valid(e.result.candidate)),peopleCount=new Set(filtered.map(e=>id(e.person.id))).size,placeCount=new Set(filtered.map(e=>e.result.candidate.lon.toFixed(5)+','+e.result.candidate.lat.toFixed(5))).size;
            const scopeLabel=scope.value==='ancestors'?'Direct ancestors':'Everyone';
            const extra=[generationLabel,scopeLabel,branchLabel].filter(Boolean).join(' · ');
            if(withHeader){
                const titles={points:'Spatial distribution of vital events',density:'Spatial concentration of family origins',individual:'Geographic distribution of individuals',columns:'Geographic distribution of family population',territories:'Estimated spatial influence of family branches',spider:'Intergenerational geographic connections',surnames:'Geographic distribution of patrilineal descent'};
                const methods={points:'Mapped birth, death and marriage locations; lines connect recorded birth and death endpoints, not documented travel routes.',density:'Relative spatial concentration of geocoded individuals; intensity depends on the selected weighting settings.',individual:'Individual markers represent geocoded genealogical records.',columns:'Column height represents the number of distinct individuals associated with each locality through recorded birth, death or marriage events.',territories:'Coloured areas represent distance-weighted clusters of recorded family locations, not historical territorial boundaries.',spider:'Connections represent inferred geographic links between successive generations, not documented migration routes.',surnames:'Colour-coded lines trace recorded father–child relationships within selected patrilineal branches.'};
                const kind=display.value,pad=14,header=EXPORT_HEADER,g=ctx;g.setTransform(scale,0,0,scale,0,0);
                g.fillStyle='#fff';g.fillRect(0,0,w,header);g.textBaseline='top';
                const maxWidth=w-2*pad;
                function line(value,font,color,y){g.font=font;g.fillStyle=color;let text=String(value);if(g.measureText(text).width>maxWidth){while(text.length&&g.measureText(text+'…').width>maxWidth)text=text.slice(0,-1);text+='…';}g.fillText(text,pad,y,maxWidth);}
                line('FACIDRA  /  GENEALOGICAL CARTOGRAPHY','600 8px system-ui','#647383',5);
                line(titles[kind]||exportMode,'600 16px Georgia, serif','#20334a',17);
                line('Reference individual: '+exportName+'  |  '+extra,'10px system-ui','#34465a',37);
                line((methods[kind]||'')+(kind==='columns'&&exportChecks.territories.checked?' Shaded areas indicate estimated branch concentrations.':''),'10px system-ui','#34465a',51);
                line('Dataset: '+peopleCount+' geocoded individuals · '+placeCount+' distinct coordinate locations · '+new Date().toISOString().slice(0,10)+'  |  Source: family tree records; geocoding may be approximate. Counts refer to filtered data.','9px system-ui','#647383',65);
                g.fillStyle='#d5dce3';g.fillRect(pad,header-5,maxWidth,1);
            }
            filename=[exportName,exportMode,branchLabel,generationLabel].filter(Boolean).join(' - ')+'.png';
            }catch(error){failure=error;}finally{
                delete mapEl.dataset.exportCapture;if(originalStyle===null)mapEl.removeAttribute('style');else mapEl.setAttribute('style',originalStyle);
                try{if(state.map===map){map.setPixelRatio?.(originalRatio);map.resize();map.jumpTo(camera);updateColumnLabels();updateColumnPeople();updateExportInfo();columnPeopleList.scrollTop=originalScroll;leaderboard.scrollTop=rankingScroll;teamStats.scrollTop=legendScroll;}}catch(error){console.warn('Could not restore map viewport',error);}
            }
            try{
                if(failure)throw failure;
                if(!out||!filename){setExportStatus('Export cancelled.');return;}
                shield.textContent='Creating PNG…';blob=await pngBlob(out);
                setExportStatus('Image ready. Download, open or share it.');
            }catch(error){
                console.warn('Map export failed:',error);setExportStatus(error?.message||'Map export unavailable. Please try again.',true);
            }finally{
                if(out){out.width=1;out.height=1;}
                shield.remove();download.disabled=false;
            }
            if(blob){
                try{presentExport(blob,filename);}catch(error){setExportStatus(error?.message||'Could not open the exported image.',true);}
                if(archive){
                    const saveArchive=async()=>{
                        if(lastArchiveId===archive.id)setExportStatus('Image ready. Saving to your dashboard…');
                        try{await options.saveExport(blob,filename,archive);if(lastArchiveId===archive.id)setExportStatus('Saved to Dashboard → Map. Download, open or share it.');}
                        catch(error){console.warn('Map archive save failed:',error);if(lastArchiveId!==archive.id)return;setExportStatus('PNG is ready, but could not be saved to your dashboard. Retry or download it now.',true);const retry=document.createElement('button');retry.type='button';retry.textContent='Retry dashboard save';retry.onclick=()=>{retry.remove();saveArchive()};exportRecovery.hidden=false;exportRecovery.append(retry);}
                    };
                    saveArchive();
                }
            }
            };
        const fc=features=>({type:'FeatureCollection',features});
        function name(p){return options.personName(p)||'Unnamed person';}
        function personCaption(p){
            const year=v=>String(v||'').match(/\b\d{3,4}\b/g)?.at(-1)||'';
            const birth=year(p.birth),death=year(p.death);
            const dates=birth&&death?birth+'–'+death:birth?'* '+birth:death?'† '+death:'';
            const relation=state.relationships?.get(id(p.id))||'';
            return name(p)+(dates?' ('+dates+')':'')+(relation?' · '+relation:'');
        }
        function buildRelationships(root){
            const result=new Map(), graph=state.graph.graph, byId=state.graph.byId, start=id(root);
            if(!byId.has(start))return result;
            const paths=new Map([[start,[]]]),queue=[start];
            for(let i=0;i<queue.length;i++)for(const edge of graph.get(queue[i])||[]){
                if(paths.has(edge.to))continue;
                paths.set(edge.to,[...paths.get(queue[i]),edge.delta]);queue.push(edge.to);
            }
            const sexWord=(p,m,f,n)=>p.sex==='male'?m:p.sex==='female'?f:n;
            for(const [key,path] of paths){
                const p=byId.get(key),g=state.graph.generation.get(key),n=path.length;
                let label='';
                if(!n)label='Starting person';
                else if(state.ancestors.has(key)){
                    const d=g;
                    label=d===1?sexWord(p,'Father','Mother','Parent'):d===2?sexWord(p,'Grandfather','Grandmother','Grandparent'):d===3?sexWord(p,'Great-grandfather','Great-grandmother','Great-grandparent'):(d-2)+'× '+sexWord(p,'great-grandfather','great-grandmother','great-grandparent');
                }else if(path.every(x=>x===-1)){
                    label=n===1?sexWord(p,'Son','Daughter','Child'):n===2?sexWord(p,'Grandson','Granddaughter','Grandchild'):(n-2)+'× '+sexWord(p,'great-grandson','great-granddaughter','great-grandchild');
                }else if(n===1&&path[0]===0){
                    const base=byId.get(start),siblings=(base.siblingIds||[]).some(x=>id(x)===key)||(p.siblingIds||[]).some(x=>id(x)===start)||[base.fatherId,base.motherId].some(x=>x!=null&&[p.fatherId,p.motherId].some(y=>y!=null&&id(x)===id(y)));
                    label=siblings?sexWord(p,'Brother','Sister','Sibling'):'Partner';
                }else if(path.every(x=>x!==0)){
                    const up=path.filter(x=>x===1).length,down=n-up;
                    if(path.slice(0,up).every(x=>x===1)&&path.slice(up).every(x=>x===-1)){
                        if(up===1&&down===1)label=sexWord(p,'Brother','Sister','Sibling');
                        else if(down===1&&up>=2)label=(up>2?(up-2)+'× great-':'')+sexWord(p,'Uncle','Aunt','Aunt / uncle');
                        else if(up===1&&down>=2)label=(down>2?(down-2)+'× great-':'')+sexWord(p,'Nephew','Niece','Niece / nephew');
                        else if(up>=2&&down>=2)label='Cousin (degree '+(Math.min(up,down)-1)+(up!==down?', '+Math.abs(up-down)+' generations removed':'')+')';
                    }
                }
                result.set(key,label||(g===undefined?'Relative':'Relative · generation '+g));
            }
            return result;
        }
        function setMapRoot(key){if(!state.people.some(p=>id(p.id)===id(key)))return;stopTour(false);state.rootKey=id(key);mapRoot.value=state.rootKey;state.graph=familyGraph(state.people,key);state.ancestors=new Set();const queue=[state.rootKey];for(let i=0;i<queue.length;i++){const p=state.graph.byId.get(queue[i]);for(const parent of [p?.fatherId,p?.motherId])if(parent!=null&&id(parent)!==state.rootKey&&!state.ancestors.has(id(parent))){state.ancestors.add(id(parent));queue.push(id(parent));}}state.relationships=buildRelationships(key);for(const e of state.items)e.generation=state.graph.generation.get(id(e.person.id));const gens=[...state.graph.generation.values()],min=Math.min(0,...gens),max=Math.max(0,...gens);for(const input of [from,to]){input.min=min;input.max=max;}from.value=min;to.value=max;arrivalBaseline=false;arrivalCounts.clear();}
        function refreshData(){
            const live=options.snapshot();
            if(state.tree!==live.treeId){clearColumnSelection();clearTimeout(presentationTimer);presentationDirty=false;}
            const snapshot=live;
            const all=Object.values(snapshot.people||{});
            const signature=JSON.stringify([snapshot.rootId,...all.map(p=>[p.id,p.firstName,p.lastName,p.maidenName,p.marriedName,p.birth,p.death,p.birthPlace,p.deathPlace,p.marriage,p.marriagePlace,p.partnerships,p.fatherId,p.motherId,p.spouseIds,p.siblingIds,p.mapLocations])]);
            if(state.tree===snapshot.treeId&&state.signature===signature)return false;
            const sameTree=state.tree===snapshot.treeId;
            state.job?.abort();state.job=null;stopInference();state.manualJob?.abort();state.manualJob=null;state.busy=false;state.pick=null;$('map-pick-hint').hidden=true;
            state.tree=snapshot.treeId;state.signature=signature;state.people=all;state.serverRemainingKeys=null;state.serverResumeNeeded=false;state.serverStatusLoaded=false;
            const preferred=sameTree?state.rootKey:id(snapshot.presentation?.root??snapshot.rootId);const chosen=all.some(p=>id(p.id)===preferred)?preferred:id(snapshot.rootId);mapRoot.replaceChildren(...all.slice().sort((a,b)=>options.personName(a).localeCompare(options.personName(b))).map(p=>new Option(options.personName(p)+(id(p.id)===id(snapshot.rootId)?' (Tree starting person)':''),id(p.id))));mapRoot.value=chosen;state.rootKey=chosen;state.graph=familyGraph(all,chosen);state.items=[];state.byEvent=new Map();
            state.ancestors=new Set();const queue=[chosen];
            for(let i=0;i<queue.length;i++){const p=state.graph.byId.get(queue[i]);if(!p)continue;for(const parent of [p.fatherId,p.motherId])if(parent!=null&&!state.ancestors.has(id(parent))&&id(parent)!==chosen){state.ancestors.add(id(parent));queue.push(id(parent));}}
            state.relationships=buildRelationships(chosen);
            for(const p of all)for(const {kind,raw,date} of personRecordEvents(p)){
                if(!raw)continue;
                const event={key:id(p.id)+':'+kind,person:p,kind,raw,date,parsed:parsePlace(raw),generation:state.graph.generation.get(id(p.id)),result:null,ranked:[]};
                const override=p.mapLocations?.[kind];if(override?.raw===raw&&override.excluded){event.excluded=true;event.parsed=null;}
                if(override?.raw===raw&&valid(override.candidate)){event.override=override.candidate;event.result={candidate:event.override,confidence:'Confirmed',term:norm(event.parsed?.main)};}
                const saved=p.mapResults?.[kind];if(!event.excluded&&!event.override&&saved?.raw===raw&&saved.date===event.date&&valid(saved.result?.candidate)){event.saved=saved;event.result=saved.result;event.ranked=saved.ranked||[];}
                state.items.push(event);state.byEvent.set(event.key,event);
            }
            const gens=[...state.graph.generation.values()],min=Math.min(0,...gens),max=Math.max(0,...gens);
            for(const input of [from,to]){input.min=min;input.max=max;}
            if(!sameTree){state.selected=null;state.needsFit=true;restorePresentation(snapshot.presentation);}
            else if(state.selected&&!state.byEvent.has(state.selected))state.selected=null;
            if(!state.selected)renderDetail(null);updateGenControls();render();infer().then(ok=>{if(ok){if(state.visible){render();if(state.needsFit)fit();}else state.resumeRender=true;}});return true;
        }
        function refreshStoredResults(){
            if(!state.tree||options.snapshot().treeId!==state.tree||state.busy)return false;
            const live=options.snapshot().people||{};
            let changed=false;
            for(const e of state.items){
                if(e.override||e.excluded||e.saved)continue;
                const p=live[e.person.id],saved=p?.mapResults?.[e.kind];
                if(saved?.raw!==e.raw||saved?.date!==e.date||!valid(saved.result?.candidate))continue;
                e.saved=saved;e.result=saved.result;e.ranked=saved.ranked||[];changed=true;
            }
            if(changed){if(state.visible){render();if(state.needsFit)fit();}else state.resumeRender=true;}
            return changed;
        }
        const serverEnabled=()=>!!options.serverEnabled?.();
        function applyServerJob(data,items=state.items,collect=null){
            if(items!==state.items)return false;
            state.serverStatusLoaded=true;if(!state.visible)state.resumeRender=true;state.serverRemainingKeys=Array.isArray(data.remainingKeys)?new Set(data.remainingKeys):null;
            state.serverResumeNeeded=!!data.exists&&!data.done;
            const changes=[];
            for(const incoming of data.entries||[]){
                const e=state.byEvent.get(id(incoming.personId)+':'+incoming.kind);
                if(!e||e.override||e.excluded||e.raw!==incoming.raw||e.date!==incoming.date||(data.recovered&&e.saved))continue;
                if(!incoming.result&&(!data.done||!state.job||(state.searchScope==='pending'&&e.saved)))continue;
                const nextResult=incoming.result||null,nextRanked=incoming.ranked||[];
                if(JSON.stringify(e.result)===JSON.stringify(nextResult)&&JSON.stringify(e.ranked)===JSON.stringify(nextRanked))continue;
                e.result=nextResult;e.ranked=nextRanked;
                e.saved=e.result?{result:e.result,ranked:e.ranked}:null;
                changes.push({...incoming,replace:true});
            }
            if(collect){for(const change of changes)collect.set(id(change.personId)+':'+change.kind,change);}
            else if(changes.length)Promise.resolve(options.saveMapResults?.(state.tree,changes)).catch(console.warn);
            return true;
        }
        async function locateOnServer(searchScope){
            if(state.busy){state.job?.abort();return;}
            if(!state.visible||!state.tree)return;
            stopInference();const job=new AbortController(),tree=state.tree,items=state.items;
            const active=()=>state.job===job&&state.tree===tree&&items===state.items&&!job.signal.aborted;
            state.job=job;state.searchScope=searchScope;state.busy=true;state.userNavigatedDuringSearch=false;render();
            let note='', failures=0, lastProgress='', action='start',lastSave=Date.now();
            const collected=new Map();
            const flush=()=>{if(!collected.size)return;const entries=[...collected.values()];collected.clear();lastSave=Date.now();Promise.resolve(options.saveMapResults?.(tree,entries)).catch(console.warn);};
            const wait=ms=>new Promise(resolve=>{if(job.signal.aborted){resolve();return;}const done=()=>{clearTimeout(timer);job.signal.removeEventListener('abort',done);resolve();};const timer=setTimeout(done,ms);job.signal.addEventListener('abort',done,{once:true});});
            try{
                while(active()){
                    try{
                        const data=await options.serverMap(tree,action,searchScope,job.signal);
                        if(!active())break;
                        const progress=String(data.completed||0)+':'+String(data.total||0);
                        applyServerJob(data,items,collected);
                        if(data.entries?.length||progress!==lastProgress||data.done)render();
                        if(Date.now()-lastSave>=15000||data.done)flush();
                        status.textContent='Server search · '+remainingPeople()+' people left · '+(data.completed||0)+' / '+(data.total||0)+' locality names';
                        if(data.waiting&&data.retryAfterMs>1500)status.textContent+=' · source cooldown '+Math.ceil(data.retryAfterMs/1000)+' s';
                        $('map-search-note').textContent=data.note||'Searching all remaining names automatically. Results are saved on the server.';
                        if(state.needsFit&&state.points?.length)fit();
                        if(data.done){note='Server calculation finished. Results saved to your account.';break;}
                        if(progress!==lastProgress){lastProgress=progress;failures=0;}
                        action='step';
                        if(data.paused)throw Error(data.note||'Server temporarily paused');
                        failures=0;
                        if(data.waiting)await wait(Math.max(1000,Math.min(300000,Number(data.retryAfterMs)||1000)));
                    }catch(error){
                        if(!active())break;
                        failures++;
                        if(failures>8){note='Search could not continue after automatic retries. Completed results are saved. '+(error.message||'');break;}
                        const delay=Math.min(30000,2000*Math.pow(2,failures-1));
                        status.textContent='Search temporarily interrupted · retrying automatically in '+Math.ceil(delay/1000)+' s';
                        $('map-search-note').textContent='Completed results are saved. The search will resume automatically.';
                        action='start';searchScope='pending';
                        await wait(delay);
                    }
                }
            }catch(error){if(!job.signal.aborted)note=error.message||'Server map search unavailable.';}
            finally{
                flush();
                if(state.job===job){state.job=null;state.busy=false;render();
                    if(note)$('map-search-note').textContent=note;
                    else if(job.signal.aborted)$('map-search-note').textContent='Search paused. Completed server batches are saved; press Search remaining records to resume.';
                    if(state.points?.length&&!state.userNavigatedDuringSearch)fit();
                }
            }
        }
        let inferenceWorker=null,inferenceVersion=0,workerDisabled=false;
        const requests=new Map();
        function stopInference(){
            inferenceVersion++;
            inferenceWorker?.terminate();inferenceWorker=null;
            for(const {resolve} of requests.values())resolve(false);requests.clear();
        }
        async function infer(){
            const version=++inferenceVersion,items=state.items;
            if(serverEnabled()){
                const tree=state.tree;
                try{const data=await options.serverMap(tree,'status','pending');if(version!==inferenceVersion||items!==state.items||tree!==state.tree)return false;return applyServerJob(data,items);}
                catch(error){if(version===inferenceVersion){$('map-search-note').textContent=error.message||'Server map status unavailable.';}return false;}
            }
            if(!workerDisabled&&scriptUrl&&typeof Worker!=='undefined'){
                try{
                    if(!inferenceWorker){
                        inferenceWorker=new Worker(scriptUrl);
                        inferenceWorker.onmessage=({data})=>{
                            const req=requests.get(data.version);if(!req)return;requests.delete(data.version);
                            if(data.error){req.reject(Error(data.error));return;}
                            if(data.version!==inferenceVersion||req.items!==state.items){req.resolve(false);return;}
                            for(let i=0;i<req.items.length;i++){req.items[i].result=data.results[i].result;req.items[i].ranked=data.results[i].ranked;}
                            req.resolve(true);
                        };
                        inferenceWorker.onerror=()=>{
                            workerDisabled=true;inferenceWorker?.terminate();inferenceWorker=null;
                            for(const req of requests.values())req.reject(Error('Map calculation worker unavailable'));requests.clear();
                        };
                    }
                    const ok=await new Promise((resolve,reject)=>{
                        requests.set(version,{resolve,reject,items});
                        try{inferenceWorker.postMessage({version,cache:[...cache],graph:state.graph.graph,items:items.map(e=>({key:e.key,person:{id:e.person.id},kind:e.kind,date:e.date,raw:e.raw,parsed:e.parsed,excluded:e.excluded,override:e.override,regional:e.regional,saved:e.saved}))});}
                        catch(err){requests.delete(version);reject(err);}
                    });
                    if(ok)persistResults();return ok;
                }catch{workerDisabled=true;}
            }
            if(version!==inferenceVersion||items!==state.items)return false;
            calculateInference(state);persistResults();return true;
        }
        function persistResults(){const entries=state.items.filter(e=>!e.override&&e.result&&valid(e.result.candidate)).map(e=>({personId:e.person.id,kind:e.kind,raw:e.raw,date:e.date,result:e.result,ranked:(e.ranked||[]).slice(0,12)}));for(const e of state.items)if(!e.override&&e.result)e.saved={result:e.result,ranked:(e.ranked||[]).slice(0,12)};Promise.resolve(options.saveMapResults?.(state.tree,entries)).catch(console.warn);}
        const contextFor=(event,previous)=>familyContext(state,event,previous);
        const unknown=e=>!e.result;
        const uncertain=e=>!e.override&&(!e.result||e.result.spellingVariant||e.result.confidence==='Low'||(e.result.confidence==='Medium'&&(e.result.alternativeCount??e.ranked.length)>1));
        const personCount=events=>new Set(events.map(e=>id(e.person.id))).size;
        const remainingPeople=()=>personCount(state.items.filter(pending));
        function clearSearchCache(events){
            const terms=new Set(events.filter(e=>e.parsed).flatMap(e=>e.parsed.names.map(norm)));
            for(const key of [...cache.keys()]){
                if(terms.has(key)||terms.has(key.replace(/^gov:/,''))||(key.startsWith('gov-region:')&&terms.has(key.split(':')[1])))cacheDelete(key);
            }
            for(const e of state.items)if(e.parsed?.names.some(n=>terms.has(norm(n)))){delete e.regional;delete e.manual;}
            scheduleCache();
        }
        const pending=e=>!e.override&&!e.excluded&&e.parsed&&(serverEnabled()?(state.serverRemainingKeys?state.serverRemainingKeys.has(e.key):!e.saved):!e.saved&&e.parsed.names.some(n=>readCache(n)===undefined||readGov(n)===undefined));
        function updateGenControls(){
            const all=mode.value==='all',range=mode.value==='range';
            $('map-gen-fields').hidden=all;$('map-gen-to-wrap').hidden=!range;
            $('map-gen-from-label').textContent=range?'From generation':'Generation';
        }
        function passes(personId){
            if(scope.value==='ancestors'&&!state.ancestors?.has(id(personId)))return false;
            if(mode.value==='all')return true;
            const g=state.graph.generation.get(id(personId));
            if(g===undefined)return false;
            const a=Number(from.value),b=mode.value==='exact'?a:Number(to.value);
            return g>=Math.min(a,b)&&g<=Math.max(a,b);
        }
        const badge=(e)=>e.result?.confidence||(pending(e)?'Waiting for search':e.ranked?.length?'Check possible matches':'No matching place');
        function eventText(e){return eventLabel(e.kind)+' · '+e.raw;}
        const listViews=new Map();
        function renderList(el,items,description){
            let view=listViews.get(el);
            if(!view){
                view={limit:100,items,description};listViews.set(el,view);
                el.parentElement.addEventListener('toggle',()=>{if(el.parentElement.open)paintList(el,view);else el.replaceChildren();});
            }
            view.items=items;view.description=description;
            if(el.parentElement.open)paintList(el,view);
        }
        function paintList(el,view){
            el.replaceChildren();
            const frag=document.createDocumentFragment();
            for(const item of view.items.slice(0,view.limit)){
                const b=document.createElement('button');b.type='button';b.className='map-list-item';
                const title=document.createElement('strong');title.textContent=personCaption(item.person||item);
                const extra=document.createElement('small');extra.textContent=view.description(item);b.append(title,extra);
                b.onclick=()=>item.key?selectEvent(item.key,true):options.openPerson(item.id);
                frag.append(b);
            }
            if(view.items.length>view.limit){
                const more=document.createElement('button');more.type='button';more.className='secondary';more.textContent='Show 100 more ('+(view.items.length-view.limit)+' remaining)';
                more.onclick=()=>{view.limit+=100;paintList(el,view);};frag.append(more);
            }
            el.append(frag);
        }
        function render(){
            updateLiveProgress();
            const visible=state.items.filter(e=>passes(e.person.id));
            const located=visible.filter(e=>e.result);
            const peopleWithPlaces=new Set(state.items.map(e=>id(e.person.id)));const missing=state.people.filter(p=>passes(p.id)&&!peopleWithPlaces.has(id(p.id)));
            const unresolved=visible.filter(unknown),review=visible.filter(e=>!e.override&&String(e.raw||'').includes('?')||e.result?.spellingVariant||e.result?.confidence==='Low'||(e.result?.confidence==='Medium'&&(e.result.alternativeCount??e.ranked.length)>1));
            const remaining=lookupNames().length||(serverEnabled()&&state.serverResumeNeeded?1:0);
            const canRefine=state.items.some(e=>e.parsed&&uncertain(e));
            searchAll.disabled=state.busy||!state.items.some(e=>!e.override&&e.parsed);
            searchUncertain.disabled=state.busy||!canRefine;
            locate.disabled=!state.busy&&!remaining&&!canRefine;
            locate.textContent=state.busy?'Stop searching':remaining?(remainingPeople()?'Search remaining records ('+state.items.filter(pending).length+')':'Resume server search'):'All names searched';
            locate.disabled=!state.busy&&!remaining;
            if(!state.busy){
                status.textContent=new Set(located.map(e=>id(e.person.id))).size+' people on the map · '+located.length+' of '+visible.length+' birth, death and marriage records';
                $('map-search-note').textContent=remaining?'Press Search remaining records once. The search continues automatically until finished; you can stop at any time.':'Search finished. Recalculate uncertain places to fetch fresh matches, or Search all again to start over. Confirmed locations are kept.';
            }
            $('map-review-count').textContent=review.length;$('map-unresolved-count').textContent=unresolved.length;$('map-missing-count').textContent=missing.length;
            renderList($('map-review-list'),review,e=>eventText(e)+' · '+badge(e)+(e.result?.spellingVariant?' · Possible spelling error':'')+(!e.override&&String(e.raw||'').includes('?')?' · Uncertain original entry (?)':''));
            renderList($('map-unresolved-list'),unresolved,e=>eventText(e)+' · '+badge(e));
            renderList($('map-missing-list'),missing,p=>[p.birth,p.death].filter(Boolean).join(' – ')||'No birth, death or marriage place');
            renderList($('map-all-list'),located,e=>eventText(e));
            $('map-all-count').textContent=located.length;
            $('map-review-list').parentElement.hidden=!review.length;
            $('map-unresolved-list').parentElement.hidden=!unresolved.length;
            $('map-missing-list').parentElement.hidden=!missing.length;
            $('map-all-list').parentElement.hidden=!located.length;
            drawFeatures(visible);
            if(state.selected&&!$('map-detail').contains(document.activeElement)&&!state.manualJob)renderDetail(state.byEvent.get(state.selected));
        }
        function drawLineages(){
            if(display.value!=='surnames')return;
            const loc=new Map();for(const e of state.items){const c=e.result?.candidate,k=id(e.person.id);if(valid(c)&&e.result.confidence!=='Low'&&(!loc.has(k)||e.kind==='birth'))loc.set(k,c);}
            const graph=state.graph.byId,root=state.rootKey,depth=Number(lineageDepth.value),queue=[{k:root,d:0}],seen=new Set(),starts=[];
            for(let i=0;i<queue.length;i++){const {k,d}=queue[i];if(seen.has(k))continue;seen.add(k);const p=graph.get(k);if(!p)continue;if(d===0)starts.push(id(p.fatherId??k));if(d<depth){if(p.motherId!=null){const m=graph.get(id(p.motherId));if(m)starts.push(id(m.fatherId??m.id));queue.push({k:id(p.motherId),d:d+1});}if(p.fatherId!=null)queue.push({k:id(p.fatherId),d:d+1});}}
            const lines=[],nodes=[],used=new Set();lineageLegend.replaceChildren();let index=0;
            for(const start of new Set(starts)){if(used.has(start))continue;const chain=[],visited=new Set();let k=start;while(graph.has(k)&&!visited.has(k)){visited.add(k);used.add(k);chain.push(k);const p=graph.get(k);if(p.fatherId==null)break;k=id(p.fatherId);}const p=graph.get(start),name=p?.maidenName||p?.lastName||options.personName(p),color='hsl('+Math.round(index++*137.508%360)+',65%,42%)',row=document.createElement('label'),check=document.createElement('input');check.type='checkbox';check.checked=!hiddenLineages.has(start);row.style.cssText='display:flex;align-items:center;gap:6px;color:'+color;row.append(check,document.createTextNode(name+' · '+chain.length+' people'));check.onchange=()=>{if(check.checked)hiddenLineages.delete(start);else hiddenLineages.add(start);drawLineages();};lineageLegend.append(row);if(!check.checked)continue;
                for(let i=0;i<chain.length;i++){const c=loc.get(chain[i]);if(!c)continue;nodes.push({type:'Feature',geometry:{type:'Point',coordinates:[c.lon,c.lat]},properties:{color,name}});const b=loc.get(chain[i+1]);if(b&&(b.lon!==c.lon||b.lat!==c.lat))lines.push({type:'Feature',geometry:{type:'LineString',coordinates:[[b.lon,b.lat],[c.lon,c.lat]]},properties:{color,name}});}
            }state.lineageLines=lines;state.lineageNodes=nodes;state.map?.getSource('facidra-lineages')?.setData(fc(lines));state.map?.getSource('facidra-lineage-nodes')?.setData(fc(nodes));
        }
        function drawSpider(){
            if(display.value!=='spider')return;
            const locations=new Map(),root=state.rootKey,allowed=new Set([root,...(state.ancestors||[])]),grid=spiderArrows.checked?Math.max(25,Number(spiderTrend.value)||0):Number(spiderTrend.value)||0;
            for(const e of state.items){const k=id(e.person.id),c=e.result?.candidate;if(!allowed.has(k)||!valid(c)||e.result.confidence==='Low')continue;const old=locations.get(k);if(!old||e.kind==='birth')locations.set(k,{c,kind:e.kind});}
            const nodes=new Map(),edges=new Map(),points=[],routes=[];
            function node(k){const c=locations.get(k)?.c;if(!c)return null;const latStep=grid/111.2,lonStep=grid/(111.2*Math.max(.2,Math.cos(c.lat*Math.PI/180)));const key=grid?Math.round(c.lat/latStep)+':'+Math.round(c.lon/lonStep):c.lon+':'+c.lat;let n=nodes.get(key);if(!n){n={key,lon:0,lat:0,count:0};nodes.set(key,n);}n.lon+=c.lon;n.lat+=c.lat;n.count++;return n;}
            const personNodes=new Map();for(const k of allowed){const n=node(k);if(n)personNodes.set(k,n);}
            for(const [k,a] of personNodes){const p=state.graph.byId.get(k);for(const parent of [p?.fatherId,p?.motherId]){if(parent==null)continue;const b=personNodes.get(id(parent));if(!b||a===b)continue;const key=b.key+'>'+a.key;let edge=edges.get(key);if(!edge){edge={a:b,b:a,count:0};edges.set(key,edge);}edge.count++;}}
            const coords=n=>[n.lon/n.count,n.lat/n.count];for(const n of nodes.values())points.push({type:'Feature',geometry:{type:'Point',coordinates:coords(n)},properties:{count:n.count,root:n===personNodes.get(root)}});
            for(const e of edges.values())routes.push({type:'Feature',geometry:{type:'LineString',coordinates:[coords(e.a),coords(e.b)]},properties:{count:e.count}});
            const flows=[],heads=[];if(spiderArrows.checked){const ordered=routes.slice().sort((a,b)=>b.properties.count-a.properties.count),peak=Math.max(1,ordered[0]?.properties.count||1),major=ordered.filter(f=>f.properties.count>=Math.max(2,peak*.12)).slice(0,14);for(const f of (major.length?major:ordered.slice(0,8))){const [a,b]=f.geometry.coordinates,dx=b[0]-a[0],dy=b[1]-a[1],cos=Math.max(.2,Math.cos((a[1]+b[1])*Math.PI/360)),len=Math.hypot(dx*cos,dy);if(len<.001)continue;const bend=.17,control=[(a[0]+b[0])/2-dy*bend/cos,(a[1]+b[1])/2+dx*cos*bend],curve=[];for(let i=0;i<=24;i++){const t=i/24,u=1-t;curve.push([u*u*a[0]+2*u*t*control[0]+t*t*b[0],u*u*a[1]+2*u*t*control[1]+t*t*b[1]]);}const width=5+16*Math.sqrt(f.properties.count/peak),tip=curve[24],prev=curve[23],angle=Math.atan2(tip[1]-prev[1],(tip[0]-prev[0])*cos)*180/Math.PI;flows.push({type:'Feature',geometry:{type:'LineString',coordinates:curve},properties:{width,count:f.properties.count}});heads.push({type:'Feature',geometry:{type:'Point',coordinates:tip},properties:{angle:90-angle,size:Math.min(2.2,.8+width/12)}});}}
            state.spiderFlows=flows;state.spiderHeads=heads;state.map?.getSource('facidra-spider-flows')?.setData(fc(flows));state.map?.getSource('facidra-spider-heads')?.setData(fc(heads));state.spiderRoutes=routes;state.spiderNodes=points;state.map?.getSource('facidra-spider-routes')?.setData(fc(routes));state.map?.getSource('facidra-spider-nodes')?.setData(fc(points));
            spiderNote.textContent=routes.length+' connections · '+locations.size+' located ancestors and starting person. Inferred links, not documented travel routes.';
        }
        function drawFeatures(events){drawSpider();drawLineages();
            const points=[],lines=[],groups=new Map(),densityPlaces=[],placeIndex=new Map();
            const keysFor=c=>[...new Set([...(c.key?['id:'+c.key]:[]),...[c.name,...(c.aliases||[])].map(norm).filter(Boolean).map(n=>'name:'+n)])];
            for(const e of events){
                const c=e.result?.candidate;if(!c)continue;
                const coords=[c.lon,c.lat], props={event:e.key,kind:eventType(e.kind),confidence:e.result.confidence};
                points.push({type:'Feature',geometry:{type:'Point',coordinates:coords},properties:props});
                const k=id(e.person.id);if(!groups.has(k))groups.set(k,{});groups.get(k)[e.kind]={coords,confidence:e.result.confidence};
                // Count a person once per actual locality, even when both life
                // events took place there. Only reasonably supported assignments
                // contribute to the density overlay.
                if(e.result.confidence!=='Low'){
                    const keys=keysFor(c),possible=new Set(keys.flatMap(key=>placeIndex.get(key)||[]));
                    let place=[...possible].sort((a,b)=>a.index-b.index).find(d=>sameLocality(d.c,c));
                    if(!place){
                        place={c,people:new Set(),events:new Map(),eventKinds:new Map(),index:densityPlaces.length};densityPlaces.push(place);
                        for(const key of keys){if(!placeIndex.has(key))placeIndex.set(key,[]);placeIndex.get(key).push(place);}
                    }
                    place.people.add(k);if(!place.events.has(k))place.events.set(k,e.key);if(!place.eventKinds.has(k))place.eventKinds.set(k,new Set());place.eventKinds.get(k).add(e.kind);
                }
            }
            for(const [person,g] of groups){
                if(g.birth&&g.death&&(g.birth.coords[0]!==g.death.coords[0]||g.birth.coords[1]!==g.death.coords[1])){
                    lines.push({type:'Feature',geometry:{type:'LineString',coordinates:[g.birth.coords,g.death.coords]},properties:{person,confidence:[g.birth.confidence,g.death.confidence].includes('Low')?'Low':'Other'}});
                }
            }
            const centerPeople=new Map();for(const e of events){const c=e.result?.candidate,k=id(e.person.id);if(valid(c)&&e.result.confidence!=='Low'&&(!centerPeople.has(k)||e.kind==='birth'))centerPeople.set(k,c);}let x=0,y=0,z=0;for(const c of centerPeople.values()){const a=c.lat*Math.PI/180,b=c.lon*Math.PI/180;x+=Math.cos(a)*Math.cos(b);y+=Math.cos(a)*Math.sin(b);z+=Math.sin(a);}state.centerFeatures=centerPeople.size?[{type:'Feature',geometry:{type:'Point',coordinates:[Math.atan2(y,x)*180/Math.PI,Math.atan2(z,Math.hypot(x,y))*180/Math.PI]},properties:{label:'Geographic center'}}]:[];state.map?.getSource('facidra-center')?.setData(fc(state.centerFeatures));
            const peak=Math.max(1,...densityPlaces.map(p=>p.people.size));
            const heat=densityPlaces.map(p=>({type:'Feature',geometry:{type:'Point',coordinates:[p.c.lon,p.c.lat]},
                properties:{count:p.people.size,weight:Math.max(.06,Math.pow(p.people.size/peak,.72))}}));
            const individuals=[],columns=[],membership=branchMembership();updateBranchLegend(membership.branches);teamBranches=membership.branches;teamPeople=new Map();
            for(const place of densityPlaces){
                const c=place.c, count=place.people.size;
                let i=0;for(const person of place.people){
                    const angle=i*2.39996323, radius= i===0?0: .00022*Math.sqrt(i);
                    const eventKey=place.events.get(person);
                    individuals.push({type:'Feature',geometry:{type:'Point',coordinates:[c.lon+Math.cos(angle)*radius/Math.max(.2,Math.cos(c.lat*Math.PI/180)),c.lat+Math.sin(angle)*radius]},properties:{event:eventKey||'',count}});i++;
                }
                const ring=[],radius=.0012;
                for(let j=0;j<=16;j++){const a=j*Math.PI/8;ring.push([c.lon+Math.cos(a)*radius/Math.max(.2,Math.cos(c.lat*Math.PI/180)),c.lat+Math.sin(a)*radius]);}
                const counts=new Map();let unassigned=0;for(const person of place.people){const slots=membership.members.get(person);if(!slots?.size){unassigned++;continue;}for(const slot of slots){counts.set(slot,(counts.get(slot)||0)+1);if(!teamPeople.has(slot))teamPeople.set(slot,new Set());teamPeople.get(slot).add(person);}}
                place.branchCounts=counts;place.personBranches=new Map([...place.people].map(person=>[person,[...(membership.members.get(person)||[])]]));
                const parts=Number(branchSelect.value)?[...counts].map(([slot,n])=>({n,color:branchColors[slot]})).concat(unassigned?[{n:unassigned,color:'#a2a5ab'}]:[]):[{n:count,color:'#914d4d'}];
                const sum=parts.reduce((a,b)=>a+b.n,0)||1,totalHeight=150+count/peak*9000;let offset=0;
                for(const part of parts){const baseFraction=offset/sum;offset+=part.n;const topFraction=offset/sum;columns.push({type:'Feature',geometry:{type:'Polygon',coordinates:[ring]},properties:{key:placeKey(place),count,totalHeight,baseFraction,topFraction,base:totalHeight*baseFraction,height:totalHeight*topFraction,color:part.color}});}
            }
            state.individuals=individuals;state.columns=columns;scheduleTerritories(densityPlaces);updateTeamStats();
            state.columnRanking=densityPlaces.slice().sort((a,b)=>b.people.size-a.people.size||a.c.name.localeCompare(b.c.name));
            updateArrivals(state.columnRanking);
            updateColumnLeaderboard();
            state.points=points;state.lines=lines;state.heat=heat;state.heatPeak=peak;updateHeatBalance();
            state.map?.getSource('facidra-individuals')?.setData(fc(individuals));
            paintColumns();
            $('map-heat-maximum').textContent=!heat.length?'No reliable locations yet':peak>1?peak+' people at the busiest place':'1 person per place';
            if(!state.map)return;
            state.map.getSource('facidra-events')?.setData(fc(points));
            state.map.getSource('facidra-lives')?.setData(fc(lines));
            state.map.getSource('facidra-density')?.setData(fc(heat));
        }
        function ancestorFitCamera(width,height){
            const people=new Map();for(const e of state.items){const k=id(e.person.id),c=e.result?.candidate;if(!state.ancestors?.has(k)||!valid(c)||e.result.confidence==='Low')continue;if(!people.has(k)||e.kind==='birth')people.set(k,c);}
            const points=[...people.values()];if(!points.length)return null;
            let x=0,y=0,z=0;for(const c of points){const a=c.lat*Math.PI/180,b=c.lon*Math.PI/180;x+=Math.cos(a)*Math.cos(b);y+=Math.cos(a)*Math.sin(b);z+=Math.sin(a);}
            const center=[Math.atan2(y,x)*180/Math.PI,Math.atan2(z,Math.hypot(x,y))*180/Math.PI];
            const merc=lat=>Math.log(Math.tan(Math.PI/4+Math.max(-85,Math.min(85,lat))*Math.PI/360))/(2*Math.PI);
            width=Math.max(40,width-96);height=Math.max(40,height-96);
            const required=points.map(c=>Math.max(Math.abs(((c.lon-center[0]+540)%360)-180)/360*1024/width,Math.abs(merc(c.lat)-merc(center[1]))*1024/height)).sort((a,b)=>a-b);
            const ratio=required[Math.ceil(points.length*.8)-1],zoom=Math.max(1,Math.min(12,ratio>0?-Math.log2(ratio):12));
            return {center,zoom};
        }
        function fit(allPlaces=false){
            if(touring||!state.map||!state.points?.length||mapEl.dataset.exportCapture)return;
            if(allPlaces!==true&&state.needsFit){
                const camera=ancestorFitCamera(mapEl.clientWidth,mapEl.clientHeight);
                if(camera){state.map.easeTo({...camera,bearing:0,pitch:0,duration:650},{facidraAutoFit:'ancestors'});state.needsFit=false;return;}
            }
            const bounds=new state.lib.LngLatBounds();
            for(const p of state.points)bounds.extend(p.geometry.coordinates);
            state.map.fitBounds(bounds,{padding:48,maxZoom:12,duration:650},{facidraAutoFit:'all'});
            state.needsFit=false;
        }
        function renderDetail(e){
            const box=$('map-detail');box.hidden=!e;box.replaceChildren();if(!e)return;
            const title=document.createElement('strong');title.textContent=personCaption(e.person);box.append(title);
            const sub=document.createElement('small');sub.textContent=eventText(e)+(e.date?' · '+e.date:'')+' · '+(e.generation===undefined?'Unknown generation':'Generation '+e.generation);box.append(sub);
            const result=document.createElement('p');result.textContent=e.result?label(e.result.candidate)+(placeType(e.result.candidate)?' · '+placeType(e.result.candidate):'')+' — '+badge(e)+' confidence'+(e.result.spellingVariant?' · Possible spelling error; please confirm':''):'No reliable location selected.';box.append(result);
            const current=e.result?.candidate;if(current||e.excluded){const remove=document.createElement('button');remove.type='button';remove.className='secondary';remove.textContent=e.excluded?'Restore automatic location search':'Remove map location';remove.onclick=()=>{if(e.excluded){options.setLocation(e.person.id,e.kind,e.raw,{restore:true});}else options.setLocation(e.person.id,e.kind,e.raw,null);refreshData();selectEvent(e.key,false);};box.append(remove);}
            if(current)for(const record of current.sources||[{name:current.source,url:current.sourceUrl,license:current.license}]){
                const source=document.createElement(record.url?'a':'small');
                if(record.url){source.href=record.url;source.target='_blank';source.rel='noopener noreferrer';}
                source.textContent=(record.name||'Source')+(record.license?' · '+record.license:'');box.append(source);
            }
            for(const other of state.items.filter(x=>id(x.person.id)===id(e.person.id)&&x.key!==e.key)){const b=document.createElement('button');b.type='button';b.className='secondary';b.textContent='Show '+eventLabel(other.kind).toLowerCase()+' place · '+other.raw;b.onclick=()=>selectEvent(other.key,true);box.append(b);}
            const candidates=uniqueOptions([...(e.result?[e.result.candidate]:[]),...(e.manual||[]),...(e.ranked||[]).map(x=>x.candidate)]);
            if(candidates.length){const heading=document.createElement('strong');heading.textContent='Possible locations — select to confirm';box.append(heading);}
            for(const c of candidates.slice(0,12)){
                const b=document.createElement('button');b.type='button';b.className='map-list-item';const text=document.createElement('strong');text.textContent=label(c);
                const hint=document.createElement('small');hint.textContent=(e.override&&km(c,e.override)<.01?'Confirmed · ':e.result&&km(c,e.result.candidate)<.01?'Current suggestion · ':'Use this place · ')+(c.spellingVariant?'Possible spelling error · ':'')+(c.sources?.length>1?c.sources.length+' matching sources':c.source||'Manual');b.append(text,hint);
                b.onclick=()=>confirmLocation(e,c);box.append(b);
            }
            const search=document.createElement('input');search.type='text';search.placeholder='Town / district or Meyers ID / link';search.value=e.parsed?[e.parsed.main,...e.parsed.qualifiers].join(', '):'';search.setAttribute('aria-label','Refine locality search');
            const searchButton=document.createElement('button');searchButton.type='button';searchButton.className='secondary';searchButton.textContent='Search other places / Meyers ID';
            searchButton.onclick=async()=>{
                searchButton.disabled=true;state.manualJob?.abort();const job=new AbortController();state.manualJob=job;
                try{
                    const near=contextFor(e,new Map(state.items.map(x=>[x.key,x.result]))).sort((a,b)=>b.weight-a.weight);
                    const ref=meyersId(search.value);
                    if(ref){
                        let choices=regionalHistoricalPlaces.filter(c=>c.meyersIds?.includes(ref));
                        try{choices=uniqueOptions([...await lookupMeyersRef(ref,job.signal),...choices]);}catch(err){if(!choices.length)throw err;}
                        if(job.signal.aborted||state.byEvent.get(e.key)!==e)return;
                        e.manual=choices;
                        if(!choices.length){result.textContent='No georeferenced GOV match for this Meyers entry. Open Meyers and choose a point on the map.';return;}
                        renderDetail(e);return;
                    }
                    const parsed=parsePlace(search.value);
                    let historical=[];
                    if(parsed){
                        try{
                            const rows=parsed.qualifiers.length
                                ? await govRequest('searchRelatedByName',{superordinateName:parsed.qualifiers[0],subordinateName:parsed.names.at(-1)},job.signal)
                                : await govRequest('searchByNameAndType',{placename:parsed.main,types:GOV_TYPES},job.signal);
                            historical=govCandidates(rows,parsed.names.at(-1),parsed.qualifiers[0]||'');
                        }catch(error){if(job.signal.aborted)return;}
                    }
                    let modern=[];
                    try{modern=await manualSearch(search.value,near[0]?.c,job.signal);}
                    catch(error){if(!historical.length)throw error;}
                    const choices=uniqueOptions([...historical,...modern]);
                    if(job.signal.aborted||state.byEvent.get(e.key)!==e)return;
                    e.manual=choices;
                    if(!choices.length){result.textContent='No matching localities. Choose a point on the map or refine the name.';return;}
                    renderDetail(e);
                }catch(err){if(!job.signal.aborted)result.textContent=err.message||'Search failed.';}
                finally{searchButton.disabled=false;if(state.manualJob===job)state.manualJob=null;}
            };
            const pick=document.createElement('button');pick.type='button';pick.className='secondary';pick.textContent='Choose location on map';pick.onclick=()=>{state.pick=e.key;$('map-pick-hint').hidden=false;};
            const open=document.createElement('button');open.type='button';open.className='secondary';open.textContent='Open person in family tree';open.onclick=()=>options.openPerson(e.person.id);
            const meyersLink=document.createElement('a');meyersLink.href='https://www.meyersgaz.org/';meyersLink.target='_blank';meyersLink.rel='noopener noreferrer';meyersLink.textContent='Open Meyers Gazetteer';
            const meyersHint=document.createElement('small');meyersHint.textContent='Linked Meyers records are included via GOV. You can also paste a Meyers place URL or ID above.';
            box.append(search,searchButton,meyersLink,meyersHint,pick,open);
            if(e.override){const reset=document.createElement('button');reset.type='button';reset.className='secondary';reset.textContent='Use automatic suggestion again';reset.onclick=()=>{options.setLocation(e.person.id,e.kind,e.raw,null);refreshData();};box.append(reset);}
        }
        function confirmLocation(e,c){
            if(state.byEvent.get(e.key)!==e||!valid(c))return;
            const {spellingVariant,...confirmed}=c;
            // Apply a correction to identical original entries throughout this tree,
            // including hidden generations and birth, death and marriage events.
            // Preserve independently confirmed locations for ambiguous homonyms.
            const targets=state.items.filter(other=>other===e||(!other.override&&!other.excluded&&other.raw===e.raw));
            for(const other of targets)options.setLocation(other.person.id,other.kind,other.raw,confirmed);
            refreshData();selectEvent(e.key,true);
        }
        function selectEvent(key,move){
            const e=state.byEvent.get(key);if(!e)return;
            state.selected=key;state.pick=null;$('map-pick-hint').hidden=true;renderDetail(e);
            if(move&&e.result&&state.map)state.map.easeTo({center:[e.result.candidate.lon,e.result.candidate.lat],zoom:Math.max(state.map.getZoom(),10),duration:600});
            if(move)$('map-detail').scrollIntoView({block:'nearest',behavior:'smooth'});
        }
        function lookupNames(){
            if(serverEnabled())return [...new Set(state.items.filter(pending).flatMap(e=>e.parsed.names))];
            return [...new Map(state.items.filter(pending).flatMap(e=>e.parsed.names.filter(n=>readCache(n)===undefined||readGov(n)===undefined)).map(n=>[norm(n),n])).values()];
        }
        // Public services use independent sequential queues, with cached results and
        // cooldowns. A single user action searches all pending localities.
        async function locatePlaces(scope='pending'){
            if(serverEnabled())return locateOnServer(scope);
            if(state.busy){state.job?.abort();return;}
            if(!state.visible)return;
            await cacheReady;if(!state.visible||state.busy)return;
            if(scope==='all'||scope==='uncertain'){
                const targets=state.items.filter(e=>!e.override&&e.parsed&&(scope==='all'||uncertain(e)));
                if(!targets.length)return;
                for(const e of targets)delete e.saved;clearSearchCache(targets);
            }
            const names=lookupNames();
            if(!names.length&&!state.items.some(e=>e.parsed&&uncertain(e)))return;
            state.busy=true;state.userNavigatedDuringSearch=false;const job=new AbortController();state.job=job;render();
            const failures=new Set();let govFailed=false,wikiFailed=false,needsInference=true;
            try{
                if(scope!=='pending'){
                    if(!await infer()||state.job!==job)return;
                    needsInference=false;render();
                }
                // GOV and Wikidata have independent rate limits. Run their
                // sequential queues concurrently, while coalescing inference.
                let revision=0,applied=0,finished=false;
                const changed=()=>{revision++;needsInference=true;};
                const govQueue=async()=>{for(const n of names){if(job.signal.aborted||!state.visible||govFailed)break;if(readGov(n)!==undefined)continue;try{await lookupGov(n,job.signal);changed();}catch(err){if(!job.signal.aborted){failures.add(err.message);govFailed=true;}}}};
                const wikiQueue=async()=>{for(let i=0;i<names.length;i+=4){if(job.signal.aborted||!state.visible||wikiFailed)break;const modern=names.slice(i,i+4).filter(n=>readCache(n)===undefined);if(!modern.length)continue;try{while(Date.now()<busyUntil&&!job.signal.aborted)await new Promise(resolve=>setTimeout(resolve,Math.min(1000,busyUntil-Date.now())));if(!job.signal.aborted){await gazetteer(modern,job.signal);changed();}}catch(err){if(!job.signal.aborted){failures.add(err.message);wikiFailed=true;}}}};
                const network=Promise.all([govQueue(),wikiQueue()]).finally(()=>{finished=true;});
                while(!finished&&!job.signal.aborted&&state.job===job){
                    await new Promise(resolve=>setTimeout(resolve,700));
                    if(job.signal.aborted||state.job!==job)break;
                    if(revision!==applied){const target=revision;if(!await infer()||state.job!==job)break;applied=target;needsInference=revision!==applied;render();status.textContent='Searching · '+remainingPeople()+' people left';if(state.needsFit&&state.points?.length)fit();}
                }
                await network;
                if(!job.signal.aborted&&state.job===job&&revision!==applied){if(!await infer()||state.job!==job)return;needsInference=false;render();}
                // Retry missing or distant homonyms in the actual family's
                // administrative area using the historical register's hierarchy.
                // Keep this refinement bounded; no automatic public Photon calls.
                if(!job.signal.aborted&&!govFailed){
                    const attempted=new Set();
                    const candidates=state.items.filter(e=>e.parsed&&!e.override&&(uncertain(e)||e.parsed.qualifiers.length&&!(e.ranked?.[0]?.matchCount)||e.parsed.main.length>=7&&e.ranked?.[0]?.closest>25));
                    candidates.sort((a,b)=>Number(!!b.parsed.qualifiers.length)-Number(!!a.parsed.qualifiers.length));
                    let spellingBudget=24,inferredAttempts=0,previousResults=new Map(state.items.map(x=>[x.key,x.result])),hubs=regionalHubs(previousResults);
                    for(const e of candidates){
                        if(job.signal.aborted)break;
                        if(!e.parsed.qualifiers.length&&inferredAttempts>=12)continue;
                        const near=familyContext(state,e,previousResults,hubs).sort((a,b)=>Number(!!a.global)-Number(!!b.global)||b.weight-a.weight);
                        const area=e.parsed.qualifiers[0]||near.flatMap(a=>[a.c.admin,a.c.name,a.c.region]).flatMap(s=>String(s||'').split(',').map(x=>x.trim())).find(s=>s&&norm(s)!==norm(e.parsed.main));
                        if(!area)continue;
                        const q=e.parsed.names.at(-1),key='gov-region:'+norm(q)+':'+norm(area);
                        if(attempted.has(key))continue;attempted.add(key);
                        if(!e.parsed.qualifiers.length)inferredAttempts++;
                        try{
                            let matches=cache.get(key)?.items;
                            if(!matches){
                                status.textContent='Checking nearby historical places…';
                                const rows=await govRequest('searchRelatedByName',{superordinateName:area,subordinateName:q},job.signal);
                                matches=govCandidates(rows,q,area);cacheSet(key,matches);
                            }
                            // Search plausible historical vowel omissions even when an exact distant homonym exists.
                            if(q.length>=7&&near.length&&spellingBudget>0){
                                const variants=[...new Set([...q.matchAll(/[aeiou](?=[lmnrs])/gi)].map(m=>q.slice(0,m.index)+q.slice(m.index+1)))].filter(v=>v.length>=6).slice(0,5);
                                for(const variant of variants){
                                    if(job.signal.aborted||spellingBudget<=0)break;
                                    const vk='gov-region:'+norm(q)+':'+norm(area)+':spelling:'+norm(variant);
                                    let found=cache.get(vk)?.items;
                                    if(!found){
                                        spellingBudget--;
                                        const rows=await govRequest('searchRelatedByName',{superordinateName:area,subordinateName:variant},job.signal);
                                        found=govCandidates(rows,variant,area).filter(c=>[c.name,...(c.aliases||[])].some(n=>oneLetterOff(norm(q),norm(n)))).map(c=>({...c,spellingVariant:true}));
                                        cacheSet(vk,found);
                                    }
                                    matches=uniqueOptions([...matches,...found]);
                                }
                            }
                            needsInference=true;
                            for(const candidate of state.items)if(candidate.parsed?.names.some(n=>norm(n)===norm(q)))candidate.regional=uniqueOptions([...(candidate.regional||[]),...matches]);
                            if(!await infer()||state.job!==job||job.signal.aborted)break;needsInference=false;render();
                            previousResults=new Map(state.items.map(x=>[x.key,x.result]));hubs=regionalHubs(previousResults);
                        }catch(err){if(!job.signal.aborted)failures.add(err.message);break;}
                    }
                }
            }finally{
                if(state.job===job){
                    if(needsInference&&(!await infer()||state.job!==job))return;
                    state.busy=false;render();
                    if(failures.size)$('map-search-note').textContent='Some searches could not finish. You can use the mapped results now and retry the remaining names later. '+[...failures].join(' ');
                    else if(job.signal.aborted)$('map-search-note').textContent='Search paused. Press Search remaining records to continue.';
                    if(state.points?.length&&!state.userNavigatedDuringSearch)fit();
                }
            }
        }
        function addLayers(){
            const map=state.map;if(!map||map.getLayer('facidra-births'))return;
            for(const [source,data] of [['facidra-lineages',state.lineageLines],['facidra-lineage-nodes',state.lineageNodes],['facidra-center',state.centerFeatures]])if(!map.getSource(source))map.addSource(source,{type:'geojson',data:fc(data||[])});
            if(!map.getLayer('facidra-lineages'))map.addLayer({id:'facidra-lineages',type:'line',source:'facidra-lineages',layout:{visibility:'none','line-cap':'round','line-join':'round'},paint:{'line-color':['get','color'],'line-width':4,'line-opacity':.8}});
            if(!map.getLayer('facidra-lineage-nodes'))map.addLayer({id:'facidra-lineage-nodes',type:'circle',source:'facidra-lineage-nodes',layout:{visibility:'none'},paint:{'circle-color':['get','color'],'circle-radius':4,'circle-stroke-width':1,'circle-stroke-color':'#fff'}});
            if(!map.getLayer('facidra-center'))map.addLayer({id:'facidra-center',type:'circle',source:'facidra-center',layout:{visibility:'none'},paint:{'circle-radius':9,'circle-color':'#222','circle-stroke-width':3,'circle-stroke-color':'#fff'}});
            if(!map.getSource('facidra-spider-flows'))map.addSource('facidra-spider-flows',{type:'geojson',data:fc(state.spiderFlows||[])});
            if(!map.getSource('facidra-spider-heads'))map.addSource('facidra-spider-heads',{type:'geojson',data:fc(state.spiderHeads||[])});
            if(!map.hasImage('facidra-flow-arrow')){const canvas=document.createElement('canvas');canvas.width=32;canvas.height=32;const c=canvas.getContext('2d');c.fillStyle='#526c99';c.beginPath();c.moveTo(16,2);c.lineTo(30,27);c.quadraticCurveTo(16,21,2,27);c.closePath();c.fill();map.addImage('facidra-flow-arrow',c.getImageData(0,0,32,32));}
            if(!map.getLayer('facidra-spider-flows'))map.addLayer({id:'facidra-spider-flows',type:'line',source:'facidra-spider-flows',layout:{visibility:'none','line-cap':'round','line-join':'round'},paint:{'line-color':'#526c99','line-opacity':.85,'line-width':['get','width']}});
            if(!map.getLayer('facidra-spider-heads'))map.addLayer({id:'facidra-spider-heads',type:'symbol',source:'facidra-spider-heads',layout:{visibility:'none','icon-image':'facidra-flow-arrow','icon-size':['get','size'],'icon-rotate':['get','angle'],'icon-rotation-alignment':'map','icon-allow-overlap':true,'icon-ignore-placement':true}});
            if(!map.getSource('facidra-spider-routes'))map.addSource('facidra-spider-routes',{type:'geojson',data:fc(state.spiderRoutes||[])});
            if(!map.getSource('facidra-spider-nodes'))map.addSource('facidra-spider-nodes',{type:'geojson',data:fc(state.spiderNodes||[])});
            if(!map.getLayer('facidra-spider-routes'))map.addLayer({id:'facidra-spider-routes',type:'line',source:'facidra-spider-routes',layout:{visibility:'none','line-cap':'round','line-join':'round'},paint:{'line-color':'#526c99','line-opacity':.55,'line-width':['interpolate',['linear'],['get','count'],1,1.3,10,4,50,9]}});
            if(!map.getLayer('facidra-spider-nodes'))map.addLayer({id:'facidra-spider-nodes',type:'circle',source:'facidra-spider-nodes',layout:{visibility:'none'},paint:{'circle-color':['case',['get','root'],'#a34736','#526c99'],'circle-radius':['case',['get','root'],7,3],'circle-stroke-color':'#fff','circle-stroke-width':1}});
            if(!map.getSource('facidra-lives'))map.addSource('facidra-lives',{type:'geojson',data:fc(state.lines||[])});
            if(!map.getSource('facidra-events'))map.addSource('facidra-events',{type:'geojson',data:fc(state.points||[]),cluster:false});
            if(!map.getSource('facidra-density'))map.addSource('facidra-density',{type:'geojson',data:fc(state.heat||[]),cluster:false});
            if(!map.getSource('facidra-individuals'))map.addSource('facidra-individuals',{type:'geojson',data:fc(state.individuals||[]),cluster:false});
            if(!map.getSource('facidra-columns'))map.addSource('facidra-columns',{type:'geojson',data:fc(state.columns||[])});if(!map.getSource('facidra-branch-territories'))map.addSource('facidra-branch-territories',{type:'geojson',data:fc(territoryDisplay(state.territories||[]))});if(!map.getLayer('facidra-branch-territories'))map.addLayer({id:'facidra-branch-territories',type:'fill',source:'facidra-branch-territories',layout:{visibility:'none'},paint:{'fill-color':['get','color'],'fill-opacity':1,'fill-antialias':false}});if(!map.getSource('facidra-territory-numbers'))map.addSource('facidra-territory-numbers',{type:'geojson',data:fc([])});if(!map.getLayer('facidra-territory-numbers'))map.addLayer({id:'facidra-territory-numbers',type:'symbol',source:'facidra-territory-numbers',layout:{visibility:'none','text-field':['get','number'],'text-font':['Noto Sans Regular'],'text-size':16,'text-allow-overlap':false},paint:{'text-color':['get','color'],'text-halo-color':'#ffffff','text-halo-width':2}});if(!map.getSource('facidra-territory-flash'))map.addSource('facidra-territory-flash',{type:'geojson',data:fc([])});if(!map.getLayer('facidra-territory-flash'))map.addLayer({id:'facidra-territory-flash',type:'fill',source:'facidra-territory-flash',layout:{visibility:'none'},paint:{'fill-color':['get','color'],'fill-opacity':0,'fill-antialias':false}});
            if(!map.getLayer('facidra-individual-dots'))map.addLayer({id:'facidra-individual-dots',type:'circle',source:'facidra-individuals',layout:{visibility:'none'},paint:{'circle-radius':3,'circle-color':'#914d4d','circle-stroke-width':.7,'circle-stroke-color':'#fff'}});
            if(!map.getLayer('facidra-population-columns'))map.addLayer({id:'facidra-population-columns',type:'fill-extrusion',source:'facidra-columns',layout:{visibility:'none'},paint:{'fill-extrusion-height':['get','height'],'fill-extrusion-base':['coalesce',['get','base'],0],'fill-extrusion-color':['coalesce',['get','color'],'#914d4d'],'fill-extrusion-opacity':.85}});
            const line=['dark','satellite'].includes(state.style)?'#e4dfd4':'#536a7b';
            if(!map.getLayer('facidra-heatmap'))map.addLayer({id:'facidra-heatmap',type:'heatmap',source:'facidra-density',layout:{visibility:'none'},paint:{
                'heatmap-weight':['get','weight'],
                'heatmap-intensity':['interpolate',['linear'],['zoom'],2,1.35,8,2,14,2.25],
                'heatmap-radius':['interpolate',['linear'],['zoom'],2,16,6,26,10,40,14,54,18,77],
                'heatmap-opacity':.88,
                'heatmap-color':['interpolate',['linear'],['heatmap-density'],0,'rgba(250,229,179,0)',.1,'rgba(245,221,166,.25)',.28,'#edc576',.48,'#d98d51',.7,'#b25443',.9,'#7f3546',1,'#52253b']
            }});
            if(!map.getLayer('facidra-life-lines'))map.addLayer({id:'facidra-life-lines',type:'line',source:'facidra-lives',paint:{'line-color':line,'line-width':1.5,'line-opacity':.58}});
            if(!map.getLayer('facidra-deaths'))map.addLayer({id:'facidra-deaths',type:'circle',source:'facidra-events',filter:['==',['get','kind'],'death'],paint:{'circle-radius':['interpolate',['linear'],['zoom'],2,4,12,8,18,10],'circle-color':'#914d4d','circle-stroke-width':1.6,'circle-stroke-color':'#fff','circle-opacity':['case',['==',['get','confidence'],'Low'],.55,.95]}});
            if(!map.getLayer('facidra-births'))map.addLayer({id:'facidra-births',type:'circle',source:'facidra-events',filter:['==',['get','kind'],'birth'],paint:{'circle-radius':['interpolate',['linear'],['zoom'],2,3,12,5,18,7],'circle-color':'#407eaa','circle-stroke-width':1.4,'circle-stroke-color':'#fff','circle-opacity':['case',['==',['get','confidence'],'Low'],.55,.98]}});
            if(!map.getLayer('facidra-marriages'))map.addLayer({id:'facidra-marriages',type:'circle',source:'facidra-events',filter:['==',['get','kind'],'marriage'],paint:{'circle-radius':['interpolate',['linear'],['zoom'],2,3,12,6,18,8],'circle-color':'#a67b36','circle-stroke-width':1.4,'circle-stroke-color':'#fff','circle-opacity':['case',['==',['get','confidence'],'Low'],.55,.98]}});
            drawFeatures(state.items.filter(e=>passes(e.person.id)));
            updateMapMode(true);
            if(state.needsFit)fit();
        }
        async function ensureMap(){
            if(state.map){state.map.resize();return;}
            try{
                state.lib=await library();if(!state.visible||state.map)return;
                state.map=new state.lib.Map({container:mapEl,style:mapStyle(state.style),center:[10,50],zoom:3,minZoom:1,maxZoom:19,attributionControl:true,renderWorldCopies:false,canvasContextAttributes:{preserveDrawingBuffer:true},dragRotate:false,pitchWithRotate:false});
                const map=state.map;
                map.addControl(new state.lib.NavigationControl({showCompass:false}),'top-right');
                map.on('style.load',()=>{clearTimeout(state.styleLoadTimer);$('map-load-message').hidden=true;addLayers();map.resize();});
                map.on('move',scheduleColumnLabels);
                map.on('moveend',event=>{if(event.facidraAutoFit)lastAutoFit={kind:event.facidraAutoFit,tree:state.tree,center:map.getCenter(),zoom:map.getZoom()};updateColumnLabels();});
                map.on('error',()=>{if(!map.isStyleLoaded()&&!map.getLayer('facidra-births')){$('map-load-message').hidden=false;$('map-load-message').textContent='Loading map tiles…';}});
                map.on('load',()=>{$('map-load-message').hidden=true;addLayers();});
                map.on('click',ev=>{
                    if(state.pick){
                        const e=state.byEvent.get(state.pick);state.pick=null;$('map-pick-hint').hidden=true;
                        if(e)confirmLocation(e,{key:'manual:'+ev.lngLat.lng+','+ev.lngLat.lat,lon:ev.lngLat.lng,lat:ev.lngLat.lat,name:e.parsed?.main||e.raw,source:'Manual map location'});
                        return;
                    }
                    if(display.value==='columns'){
                        if(!map.getLayer('facidra-population-columns'))return;
                        const layers=['facidra-population-columns'];let hits=map.queryRenderedFeatures(ev.point,{layers});
                        if(!hits.length)hits=map.queryRenderedFeatures([[ev.point.x-6,ev.point.y-6],[ev.point.x+6,ev.point.y+6]],{layers});
                        const p=(state.columnRanking||[]).find(p=>placeKey(p)===hits[0]?.properties?.key);
                        if(p)selectColumn(p);else{clearColumnSelection();updateColumnLabels();}return;
                    }
                    const hitLayers=['facidra-births','facidra-deaths','facidra-marriages','facidra-individual-dots'].filter(layer=>map.getLayer(layer));
                    if(!hitLayers.length)return;
                    const features=map.queryRenderedFeatures([[ev.point.x-8,ev.point.y-8],[ev.point.x+8,ev.point.y+8]],{layers:hitLayers});
                    const keys=[...new Set(features.map(f=>f.properties.event))];
                    if(!keys.length)return;
                    const content=document.createElement('div');content.className='map-popover';
                    const count=new Set(keys.map(k=>state.byEvent.get(k)?.person.id).filter(v=>v!=null)).size;
                    const places=uniqueOptions(keys.map(k=>state.byEvent.get(k)?.result?.candidate).filter(Boolean));
                    for(const place of places){
                        const title=document.createElement('strong');title.textContent=place.name;title.style.cssText='display:block;font-size:17px;margin-bottom:3px';content.append(title);
                        const detail=document.createElement('small');detail.textContent=[placeType(place),place.admin,place.region,place.country].filter((v,i,a)=>v&&a.indexOf(v)===i&&v!==place.name).join(' · ');detail.style.cssText='display:block;margin-bottom:9px;color:#657080';if(detail.textContent)content.append(detail);
                    }
                    const heading=document.createElement('strong');heading.textContent=count+' '+(count===1?'person':'people')+' · '+keys.length+' '+(keys.length===1?'event':'events');content.append(heading);
                    for(const key of keys){
                        const e=state.byEvent.get(key);if(!e)continue;
                        const b=document.createElement('button');b.type='button';b.textContent=personCaption(e.person)+' · '+(e.kind==='birth'?'Born':e.kind==='death'?'Died':'Married');
                        b.onclick=()=>{selectEvent(key,true);popup.remove();};content.append(b);
                    }
                    const popup=new state.lib.Popup({maxWidth:'290px'}).setLngLat(ev.lngLat).setDOMContent(content).addTo(map);
                    if(keys.length===1)selectEvent(keys[0],false);
                });
                map.on('mousemove',ev=>{
                    if(state.pick){map.getCanvas().style.cursor='crosshair';return;}
                    const layers=(display.value==='columns'?['facidra-population-columns']:['facidra-births','facidra-deaths','facidra-marriages','facidra-individual-dots']).filter(l=>map.getLayer(l));
                    map.getCanvas().style.cursor=layers.length&&map.queryRenderedFeatures(ev.point,{layers}).length?'pointer':'';
                });
            }catch(err){$('map-load-message').hidden=false;$('map-load-message').textContent='Map could not load. Reopen the tab to retry.';}
        }
        function updateMapMode(preserveCamera=false){
            const view=display.value,heat=view==='density',individual=view==='individual',columns=view==='columns',territories=view==='territories';if(territories){if(!Number(branchSelect.value))branchSelect.value='2';territoryToggle.checked=true;gradientLabel.hidden=false;render();}
            const surnames=view==='surnames';lineageWrap.hidden=!surnames;if(surnames)drawLineages();const spider=view==='spider';spiderWrap.hidden=!spider;heatWrap.hidden=!heat;if(spider)drawSpider();updateColumnLeaderboard();
            $('map-point-legend').hidden=heat||spider;$('map-heat-legend').hidden=!heat;
            const map=state.map;if(!map)return;
            if(map.getLayer('facidra-heatmap'))map.setLayoutProperty('facidra-heatmap','visibility',heat?'visible':'none');
            if(map.getLayer('facidra-life-lines'))map.setLayoutProperty('facidra-life-lines','visibility',view==='points'?'visible':'none');
            for(const [layer,visible] of [['facidra-lineages',surnames],['facidra-lineage-nodes',surnames],['facidra-center',centerToggle.checked],['facidra-spider-routes',spider&&!spiderArrows.checked],['facidra-spider-flows',spider&&spiderArrows.checked],['facidra-spider-heads',spider&&spiderArrows.checked],['facidra-spider-nodes',spider&&spiderPoints.checked],['facidra-individual-dots',individual],['facidra-population-columns',columns],['facidra-branch-territories',columns||territories],['facidra-territory-flash',columns||territories],['facidra-territory-numbers',territories]])if(map.getLayer(layer))map.setLayoutProperty(layer,'visibility',visible?'visible':'none');
            for(const layer of ['facidra-births','facidra-deaths','facidra-marriages'])if(map.getLayer(layer))map.setLayoutProperty(layer,'visibility',individual||columns||territories||spider||surnames||(heat&&!heatPoints.checked)?'none':'visible');
            applyPreviewLayers();
            if(preserveCamera!==true)map.easeTo({pitch:columns?55:0,duration:450});
            for(const layer of ['facidra-births','facidra-deaths','facidra-marriages'])if(map.getLayer(layer)){
                map.setPaintProperty(layer,'circle-opacity',heat ? .40 : ['case',['==',['get','confidence'],'Low'],.55,.98]);
            }
        }
        $('map-display-mode').onchange=updateMapMode;
        scope.onchange=()=>{render();fit();};
        locate.onclick=()=>locatePlaces();
        searchAll.onclick=()=>locatePlaces('all');
        searchUncertain.onclick=()=>locatePlaces('uncertain');
        mode.onchange=()=>{updateGenControls();render();fit();};
        for(const el of [from,to])el.onchange=()=>{render();fit();};
        $('map-fit').onclick=()=>fit(true);
        $('map-style').onchange=()=>{
            const next=$('map-style').value;if(!Object.hasOwn(STYLES,next)||state.style===next)return;
            state.style=next;
            if(state.map){const map=state.map,message=$('map-load-message');clearTimeout(state.styleLoadTimer);message.hidden=false;message.textContent='Loading map style…';
                // A full reload avoids diffing incompatible base styles and guarantees style.load for our own overlays.
                map.setStyle(mapStyle(next),{diff:false});
                state.styleLoadTimer=setTimeout(()=>{if(state.style!==next||state.map!==map||map.getLayer('facidra-births'))return;if(next!=='light'){$('map-style').value='light';$('map-style').onchange();message.textContent='Selected style unavailable. Loading light map…';}else message.textContent='Map style unavailable. Switch styles to retry.';},15000);
            }
        };
        $('map-pick-cancel').onclick=()=>{state.pick=null;$('map-pick-hint').hidden=true;};
        function organizeMapSidebar(){
            const panel=$('panel-map'),style=document.createElement('style');
            style.textContent=`
            #panel-map .map-ui-section{border:1px solid #e0e5ea;border-radius:10px;padding:12px;min-width:0;margin:0 0 10px;background:var(--card-bg,#fff)}
            #panel-map .map-ui-section>summary{cursor:pointer;list-style:none;display:flex;align-items:center;justify-content:space-between;font-size:13px;font-weight:650;min-height:22px;color:#293e5b}
            #panel-map .map-ui-section>summary::-webkit-details-marker{display:none}
            #panel-map .map-ui-section>summary::after{content:'+';font-size:17px;font-weight:400;color:#82909d}
            #panel-map .map-ui-section[open]>summary::after{content:'−'}
            #panel-map .map-ui-section[open]>summary{margin-bottom:12px}
            #panel-map .map-ui-body{display:grid;gap:10px;min-width:0}
            #panel-map .map-ui-body>*{margin:0;min-width:0}
            #panel-map .map-ui-body .map-control{display:grid;gap:5px}
            #panel-map .map-ui-body select,#panel-map .map-ui-body input[type=number]{width:100%;min-width:0;box-sizing:border-box}
            #panel-map .map-ui-body label{font-size:12px}
            #panel-map .map-ui-body button{min-height:34px}
            #panel-map .map-ui-body small{font-size:11px;line-height:1.45;color:#6b7682}
            #panel-map .map-ui-body .map-disclosure{margin:0;padding:8px 0;border:0;border-bottom:1px solid #edf0f3;border-radius:0}
            #panel-map .map-ui-body .map-disclosure:last-child{border-bottom:0}
            #panel-map .map-ui-body .map-summary{padding:0;border:0;background:transparent;display:grid;gap:8px}
            #panel-map [hidden],#family-map .map-column-selection[hidden],#family-map .map-column-people[hidden],#family-map .map-export-info[hidden]{display:none!important}
            #family-map .map-column-people button:hover{background:#edf2f6!important}
            #family-map .map-column-selection button:focus-visible,#family-map .map-column-people button:focus-visible{outline:2px solid #56779a;outline-offset:1px}
            #panel-map .map-ui-title{font-size:15px;font-weight:650;color:#293e5b;margin:0 0 10px}
            #panel-map .map-ui-actions{display:grid;grid-template-columns:1fr 1fr;gap:6px}
            #panel-map .map-ui-actions button{width:100%;font-size:12px}
            #panel-map .map-ui-body #map-detail{overflow-wrap:anywhere}
            `;document.head.append(style);
            const summary=locate.closest('.map-summary'),displayControl=display.closest('.map-control'),generation=mode.closest('.map-filter'),styleControl=$('map-style').closest('.map-toolbar'),pointLegend=$('map-point-legend'),heatLegend=$('map-heat-legend'),detail=$('map-detail'),lists=[...panel.querySelectorAll('.map-disclosure')];
            const privacy=[...summary.querySelectorAll('small')].find(el=>el.id!=='map-search-note');
            const make=(name,open,items)=>{const section=document.createElement('details'),head=document.createElement('summary'),body=document.createElement('div');section.className='map-ui-section';section.open=open;head.textContent=name;body.className='map-ui-body';for(const el of items)if(el)body.append(el);section.append(head,body);return section;};
            const heading=document.createElement('div');heading.className='map-ui-title';heading.textContent='Family geography';
            const view=make('Map view',true,[displayControl,columnLabelWrap,heatWrap,spiderWrap,lineageWrap,branchWrap,centerWrap,pointLegend,heatLegend]);
            const peopleSection=make('People & generations',false,[rootWrap,scopeWrap,generation]);
            const appearance=make('Map appearance',false,[styleControl]);
            const advanced=make('Search settings',false,[searchActions,$('map-search-note'),privacy]);
            const autoSaved=document.createElement('small');autoSaved.textContent='Locations are saved automatically with this family tree.';const search=make('Location search',true,[liveProgress,status,autoSaved,locate,advanced]);
            const records=make('People & places',false,lists);
            const exports=make('Export map',true,[exportButton,exportPanel]);exports.addEventListener('toggle',()=>{if(!exports.open&&exportPreview)setExportPreview(false);});
            const selection=make('Selected location',true,[detail]);selection.hidden=detail.hidden;
            new MutationObserver(()=>{selection.hidden=detail.hidden;if(!detail.hidden)selection.open=true;}).observe(detail,{attributes:true,attributeFilter:['hidden']});
            panel.replaceChildren(heading,view,exports,peopleSection,search,selection,records,appearance);
            liveProgress.style.margin='0';liveProgress.style.padding='0 0 8px';liveProgress.style.borderBottom='0';searchActions.style.margin='0';
            const refreshLegend=()=>{pointLegend.hidden=display.value!=='points';heatLegend.hidden=display.value!=='density';};display.addEventListener('change',refreshLegend);refreshLegend();
        }
        organizeMapSidebar();
        const preferenceInputs=new Set([mapRoot,display,columnLabelToggle,scope,mode,from,to,branchSelect,territoryToggle,gradientToggle,heatBalance,heatPoints,spiderPoints,spiderTrend,spiderArrows,centerToggle,lineageDepth,$('map-style')]);
        panel.addEventListener('change',event=>{if(preferenceInputs.has(event.target))queuePresentation();});
        return {
            show(){
                state.visible=true;viewport.hidden=false;
                const loadLive=()=>{if(!state.visible)return;if(!refreshData()){refreshStoredResults();if(state.resumeRender){state.resumeRender=false;render();if(state.needsFit)fit();}if(serverEnabled()&&!state.busy&&(!state.serverStatusLoaded||state.serverResumeNeeded))infer().then(ok=>{if(ok&&state.visible)render();});}};
                if(serverEnabled())loadLive();else cacheReady.then(loadLive);
                ensureMap();requestAnimationFrame(()=>state.map?.resize());
            },
            hide(){if(exportPreview)setExportPreview(false);flushPresentation();state.visible=false;state.job?.abort();state.manualJob?.abort();state.pick=null;$('map-pick-hint').hidden=true;viewport.hidden=true;},
            refresh(){if(state.visible&&(serverEnabled()||cacheLoaded)){if(!refreshData())refreshStoredResults();}},
            refreshStoredResults
        };
    }
    window.FacidraFamilyMap={create,personLocation,sameLocality,library,mapStyle,addPlaceBuildings,prepareHybridRoofs,addHybridRoofs,defaultStyle:STYLES.light};
})();
