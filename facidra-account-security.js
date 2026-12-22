/* Public configuration and account-scoped temporary cache guard. No secrets. */
(() => {
    'use strict';
    const projectOrigin='https://iehjmgwvdocbtawulduc.supabase.co';
    window.facidraValidPublicConfig=function(config){
        try {
            if(!config||new URL(config.supabase_url).origin!==projectOrigin||String(config.supabase_url).replace(/\/$/,'')!==projectOrigin)return false;
            const key=String(config.supabase_publishable_key||'');
            if(key.startsWith('sb_publishable_'))return true;
            const pieces=key.split('.');
            if(pieces.length!==3)return false;
            const chars=pieces[1].replace(/-/g,'+').replace(/_/g,'/');
            return JSON.parse(atob(chars+'='.repeat((4-chars.length%4)%4))).role==='anon';
        }catch{return false;}
    };
    window.facidraPurgeTreeCache=async function({refusePending=false}={}){
        if(window.indexedDB){
            const db=await new Promise((resolve,reject)=>{
                const req=indexedDB.open('FacidraFamilyTrees',1);
                req.onupgradeneeded=()=>{if(!req.result.objectStoreNames.contains('trees'))req.result.createObjectStore('trees',{keyPath:'id'});};
                req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);
            });
            try{
                if(db.objectStoreNames.contains('trees'))await new Promise((resolve,reject)=>{
                    const tx=db.transaction('trees','readwrite'),store=tx.objectStore('trees'),request=store.getAll();
                    let pending=false;
                    request.onsuccess=()=>{pending=refusePending&&request.result.some(row=>row.pendingSync);if(pending){tx.abort();return;}store.clear();};
                    tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(new Error(pending?'Unsynced edits remain. Open your family tree and sync first.':'Could not clear local family tree data.'));
                });
            }finally{db.close();}
        }
        for(const key of ['facidraCustomTreeV2','facidraCustomTree','facidraTreesCatalogV1','facidraActiveTreeIdV1','facidraImageGroupingConfigV1','facidraLocalTreeOwnerV1'])localStorage.removeItem(key);
        for(const key of ['facidraPendingTreeTitle','facidraPendingGedcom'])sessionStorage.removeItem(key);
    };
})();