let database;
export function openDB() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('color-ledger', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('state');
    request.onsuccess = () => { database = request.result; database.onversionchange = () => database.close(); resolve(database); };
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('Close other Color Ledger windows and reopen the app.'));
  });
}
export async function readState() {
  const db = database || await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('state', 'readonly'), store = tx.objectStore('state');
    const request = store.get('ledger'), draft = store.get('draft'), sync = store.get('sync');
    tx.oncomplete = () => { const value = request.result; if (value && draft.result) value.draft = draft.result; if (value && sync.result) value.sync = sync.result; resolve(value); };
    tx.onerror = tx.onabort = () => reject(tx.error);
  });
}
export async function writeState(data) {
  const db = database || await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('state', 'readwrite');
    tx.objectStore('state').put(data, 'ledger');
    tx.objectStore('state').delete('draft');
    tx.objectStore('state').delete('sync');
    tx.oncomplete = () => resolve();
    tx.onerror = tx.onabort = () => reject(tx.error || new Error('Saving was interrupted.'));
  });
}
export async function writeDraft(draft) {
  const db = database || await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('state', 'readwrite');
    tx.objectStore('state').put(draft, 'draft');
    tx.oncomplete = () => resolve();
    tx.onerror = tx.onabort = () => reject(tx.error || new Error('Draft saving was interrupted.'));
  });
}
export async function writeSync(sync) {
  const db = database || await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('state', 'readwrite');
    tx.objectStore('state').put(sync, 'sync');
    tx.oncomplete = () => resolve();
    tx.onerror = tx.onabort = () => reject(tx.error || new Error('Sync status saving was interrupted.'));
  });
}
