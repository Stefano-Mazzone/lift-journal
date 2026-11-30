// A dedicated database with one atomic, add-only transaction per rehearsal.
const databaseName = "lift-journal-encrypted-restore-rehearsal";
const storeName = "copies";

export function encryptedRestoreDestination(factory = globalThis.indexedDB) {
  async function transact(mode, operation, signal) {
    signal?.throwIfAborted();
    if (!factory) throw Error("Isolated browser storage is unavailable.");
    const db = await new Promise((resolve, reject) => {
      const request = factory.open(databaseName, 1);
      request.onupgradeneeded = () => request.result.createObjectStore(storeName, { keyPath: "id" });
      request.onerror = () => reject(request.error);
      request.onblocked = () => {
        request.onsuccess = () => request.result.close();
        reject(Error("Isolated browser storage is blocked."));
      };
      request.onsuccess = () => resolve(request.result);
    });
    try {
      signal?.throwIfAborted();
      return await new Promise((resolve, reject) => {
        const tx = db.transaction(storeName, mode);
        const abort = () => {
          try { tx.abort(); }
          catch (error) { if (error.name !== "InvalidStateError") throw error; }
        };
        const detach = () => signal?.removeEventListener("abort", abort);
        tx.oncomplete = () => { detach(); resolve(result); };
        tx.onabort = () => {
          detach();
          reject(signal?.reason ?? tx.error ?? Error("Isolated transaction was interrupted."));
        };
        signal?.addEventListener("abort", abort, { once: true });
        let result;
        try {
          const request = operation(tx.objectStore(storeName));
          request.onsuccess = () => { result = request.result; };
        } catch (error) {
          tx.abort();
          reject(error);
        }
      });
    } finally {
      db.close();
    }
  }
  return {
    add: (record, signal) => transact("readwrite", store => store.add(record), signal),
    read: id => transact("readonly", store => store.get(id))
  };
}
