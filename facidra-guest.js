/* Local-only guest draft. Own database, so account cache clearing never touches it. */
window.FacidraGuest = (() => {
    function run(mode, action) {
        return new Promise((resolve, reject) => {
            const open = indexedDB.open('FacidraGuestDraft', 1);
            open.onupgradeneeded = () => open.result.createObjectStore('draft');
            open.onerror = () => reject(open.error);
            open.onsuccess = () => {
                const db = open.result, tx = db.transaction('draft', mode);
                const result = action(tx.objectStore('draft'));
                tx.oncomplete = () => { db.close(); resolve(result.value ?? result.result); };
                tx.onerror = tx.onabort = () => { db.close(); reject(tx.error); };
            };
        });
    }
    const get = () => run('readonly', s => s.get('current'));
    const put = draft => run('readwrite', s => s.put(draft, 'current'));
    const del = () => run('readwrite', s => s.delete('current'));
    /* Atomic read-modify-write; does nothing without a draft. */
    const update = change => run('readwrite', s => {
        const out = {};
        s.get('current').onsuccess = e => {
            const draft = e.target.result;
            if (draft) { change(draft); s.put(draft, 'current'); out.value = draft; }
        };
        return out;
    });
    async function pendingFor(user) {
        const d = await get();
        if (!d?.claim || sessionStorage.getItem('facidraClaimLater')) return false;
        if (d.transferredTo) return d.transferredTo === user.id;
        return !d.claim.email || d.claim.email === String(user.email || '').toLowerCase();
    }
    return { get, put, del, update, pendingFor };
})();
