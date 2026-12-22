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
    // This is a navigation hint only. Protected pages still verify the account with Supabase.
    window.facidraHasStoredSession=function(){
        try{
            const raw=localStorage.getItem('sb-iehjmgwvdocbtawulduc-auth-token');
            if(!raw)return false;
            const session=JSON.parse(raw);
            return Boolean(session?.access_token && session?.refresh_token && session?.user?.id);
        }catch{return null;}
    };
    window.facidraIsAuthCallback=function(){
        return new URLSearchParams(location.search).has('code') ||
            new URLSearchParams(location.hash.slice(1)).has('access_token');
    };
    let configPromise, sdkPromise;
    window.facidraGetPublicConfig=function(){
        try{
            const cached=JSON.parse(localStorage.getItem('facidraSupabaseConfigV1')||'null');
            if(window.facidraValidPublicConfig(cached))return Promise.resolve(cached);
        }catch{}
        if(!configPromise){
            const controller=new AbortController();
            const timer=setTimeout(()=>controller.abort(),60000);
            configPromise=fetch('https://facidra-image-grouping.onrender.com/api/config',{signal:controller.signal})
                .then(response=>{if(!response.ok)throw new Error('The account service is temporarily unavailable. Please try again.');return response.json();})
                .then(config=>{
                    if(!window.facidraValidPublicConfig(config))throw new Error('The account service returned an invalid configuration.');
                    try{localStorage.setItem('facidraSupabaseConfigV1',JSON.stringify(config));}catch{}
                    return config;
                }).finally(()=>{clearTimeout(timer);configPromise=null;});
        }
        return configPromise;
    };
    window.facidraLoadAuthSdk=function(){
        if(window.supabase?.createClient)return Promise.resolve();
        const load=src=>new Promise((resolve,reject)=>{
            const script=document.createElement('script');
            const timer=setTimeout(()=>finish(new Error('Authentication library took too long to load.')),9000);
            function finish(error){
                clearTimeout(timer);
                script.onload=script.onerror=null;
                if(error){script.remove();reject(error);}else resolve();
            }
            script.src=src;script.async=true;
            script.onload=()=>window.supabase?.createClient?finish():finish(new Error('Authentication library did not initialize.'));
            script.onerror=()=>finish(new Error('Could not load authentication library.'));
            document.head.appendChild(script);
        });
        if(!sdkPromise)sdkPromise=load('https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2')
            .catch(()=>load('https://unpkg.com/@supabase/supabase-js@2/dist/umd/supabase.js'))
            .finally(()=>{sdkPromise=null;});
        return sdkPromise;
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