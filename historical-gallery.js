import {getHistoricalPlaces,placeAsset} from './historical-catalog.js';

export function installHistoricalGallery(){
 document.title='Historische Orte · Facidra';document.body.classList.add('gallery-page');
 document.getElementById('status').hidden=true;
 const style=document.createElement('style');style.textContent=`
 body.gallery-page{position:fixed;inset:0;width:100%;height:100%;background:#f7f5ef;color:#26382d;overflow:hidden}
 body.gallery-page>#view,body.gallery-page>header,body.gallery-page>#controls,body.gallery-page>footer,body.gallery-page>#place-menu-button,body.gallery-page>#place-menu,body.gallery-page>#photoCapture{display:none!important}
 #historical-gallery{position:absolute;inset:0;overflow:auto;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;padding:calc(30px + env(safe-area-inset-top)) calc(24px + env(safe-area-inset-right)) calc(34px + env(safe-area-inset-bottom)) calc(24px + env(safe-area-inset-left));background:#f7f5ef;font-family:system-ui,-apple-system,sans-serif}
 .gallery-shell{max-width:1180px;margin:0 auto}
 .gallery-nav{display:flex;align-items:center;justify-content:space-between;margin-bottom:42px}
 .gallery-brand{font:600 23px Georgia,serif;color:#33483a;letter-spacing:-.7px;text-decoration:none}
 .gallery-nav a:last-child{font-size:13px;font-weight:600;color:#5a6c5e;text-decoration:none}
 .gallery-title{font:500 clamp(32px,5vw,53px)/1.08 Georgia,serif;letter-spacing:-1.6px;color:#28392e;margin:0 0 10px}
 .gallery-intro{font-size:15px;line-height:1.55;color:#5a655d;margin:0 0 25px;max-width:660px}
 .gallery-search{display:flex;align-items:center;gap:10px;width:min(380px,100%);background:#fff;border:1px solid #d5dad1;border-radius:10px;padding:0 13px;height:44px;margin:0 0 25px;color:#718174}
 .gallery-search svg{width:18px;height:18px;flex-shrink:0}
 .gallery-search input{font:16px system-ui;min-width:0;width:100%;border:0;outline:none;background:transparent;color:#26382d}
 .gallery-search:focus-within{border-color:#678271;box-shadow:0 0 0 2px #b4c8b45c}
 .gallery-status{color:#647165;font:14px/1.5 system-ui;margin:14px 0}
 .gallery-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,285px),1fr));gap:20px;align-items:start}
 .gallery-card{display:block;color:inherit;text-decoration:none;background:#fff;border:1px solid #e1e3db;border-radius:14px;overflow:hidden;box-shadow:0 3px 14px #2534280a;transition:box-shadow .16s,transform .16s}
 .gallery-card:focus-visible{outline:2px solid #548269;outline-offset:3px}
 @media(hover:hover){.gallery-card:hover{transform:translateY(-3px);box-shadow:0 8px 26px #25342820}}
 .gallery-thumb{position:relative;aspect-ratio:16/9;background:#dfe3d3;overflow:hidden;display:grid;place-items:center}
 .gallery-thumb img{display:block;width:100%;height:100%;object-fit:cover;position:absolute;inset:0;opacity:0;transition:opacity .2s}
 .gallery-thumb img.loaded{opacity:1}
 .gallery-placeholder{font:13px system-ui;color:#5c705e;text-align:center;padding:12px}
 .gallery-meta{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:17px 18px 18px}
 .gallery-meta h2{font:600 21px/1.15 Georgia,serif;margin:0 0 5px}
 .gallery-meta small{display:block;font:12px system-ui;color:#657367}
 .gallery-open{display:grid;place-items:center;border:1px solid #dfe4da;background:#f7f8f3;color:#526b58;border-radius:50%;width:35px;height:35px;flex:0 0 35px}
 .gallery-open svg{width:18px;height:18px}
 .gallery-attribution{font-size:11px;line-height:1.55;color:#71796e;margin:34px 0 0}
 .gallery-attribution a{color:inherit}
 @media(max-width:600px){#historical-gallery{padding:calc(18px + env(safe-area-inset-top)) calc(16px + env(safe-area-inset-right)) calc(24px + env(safe-area-inset-bottom)) calc(16px + env(safe-area-inset-left))}.gallery-nav{margin-bottom:28px}.gallery-grid{grid-template-columns:1fr;gap:15px}.gallery-title{letter-spacing:-.8px}.gallery-meta{padding:15px}}
 @media(prefers-reduced-motion:reduce){.gallery-card,.gallery-thumb img{transition:none}}
 `;document.head.append(style);
 const main=document.createElement('main');main.id='historical-gallery';main.innerHTML='<div class="gallery-shell"><div class="gallery-nav"><a class="gallery-brand" href="/">Facidra</a><a href="/">Zur Startseite</a></div><h1 class="gallery-title">Historische Orte</h1><p class="gallery-intro">Entdecke rekonstruierte Orte des 19. Jahrhunderts in 3D.</p><label class="gallery-search"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 4 4"/></svg><input type="search" placeholder="Ort suchen" aria-label="Ort suchen" autocomplete="off"></label><p class="gallery-status" role="status">Orte werden geladen …</p><div class="gallery-grid"></div><p class="gallery-attribution">Historische Näherungen. Datenquelle: <a href="https://www.geodaten.bayern.de" target="_blank" rel="noopener">Bayerische Vermessungsverwaltung</a> (CC BY 4.0) · © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap-Mitwirkende</a> (ODbL).</p></div>';document.body.append(main);
 const grid=main.querySelector('.gallery-grid'),status=main.querySelector('.gallery-status'),search=main.querySelector('input');let cards=[];
 function normalize(s){return String(s||'').toLocaleLowerCase('de').normalize('NFD').replace(/[\u0300-\u036f]/g,'').trim()}
 function filter(){const query=normalize(search.value);let n=0;for(const {card,key} of cards){card.hidden=!!query&&!key.includes(query);if(!card.hidden)n++}status.hidden=n!==0;status.textContent=n===0?'Keine passenden Orte gefunden.':''}
 search.addEventListener('input',filter);
 function cardFor(row){const card=document.createElement('a');card.className='gallery-card';card.href='historical-view.html?place='+encodeURIComponent(row.slug);
  const thumb=document.createElement('div');thumb.className='gallery-thumb';const placeholder=document.createElement('span');placeholder.className='gallery-placeholder';placeholder.textContent='Vorschau lädt …';const img=document.createElement('img');img.alt='Reduzierte historische Modellvorschau von '+row.name;img.loading='lazy';img.decoding='async';img.width=800;img.height=450;img.onload=()=>{img.classList.add('loaded');placeholder.hidden=true};img.onerror=()=>{img.remove();placeholder.textContent='Vorschau wird erstellt'};thumb.append(placeholder,img);img.src=placeAsset(row,'preview.webp');
  const meta=document.createElement('div');meta.className='gallery-meta';const copy=document.createElement('div'),name=document.createElement('h2'),year=document.createElement('small');name.textContent=row.name;year.textContent='Um '+row.year+' · 3D-Rekonstruktion';copy.append(name,year);const arrow=document.createElement('span');arrow.className='gallery-open';arrow.innerHTML='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14m-6-6 6 6-6 6"/></svg>';meta.append(copy,arrow);card.append(thumb,meta);return card
 }
 async function load(){status.hidden=false;status.textContent='Orte werden geladen …';try{const rows=await getHistoricalPlaces();grid.replaceChildren();cards=rows.map(row=>{const card=cardFor(row);grid.append(card);return {card,key:normalize(row.name)}});if(!cards.length){status.textContent='Noch keine rekonstruierten Orte veröffentlicht.';return}filter()}catch(e){status.replaceChildren(document.createTextNode('Die Ortsliste konnte nicht geladen werden. '));const retry=document.createElement('button');retry.type='button';retry.textContent='Erneut versuchen';retry.onclick=load;status.append(retry)}}
 load()
}
