// Separate from both the active vault and the restore rehearsal database.
const storeName = "workspaces";

export function encryptedEditorStorage(factory = globalThis.indexedDB) {
  return workspaceStorage("lift-journal-encrypted-editor-test", factory);
}

export function privateWorkoutStorage(factory = globalThis.indexedDB) {
  return workspaceStorage("lift-journal-private-workout-preview", factory);
}

function workspaceStorage(databaseName, factory) {
  async function transact(mode, signal, operation) {
    signal?.throwIfAborted();
    if (!factory) throw Error("Encrypted editor storage is unavailable.");
    const db = await new Promise((resolve, reject) => {
      const request = factory.open(databaseName, 1);
      request.onupgradeneeded = () => request.result.createObjectStore(storeName, { keyPath: "owner" });
      request.onerror = () => reject(request.error);
      request.onblocked = () => {
        request.onsuccess = () => request.result.close();
        reject(Error("Encrypted editor storage is blocked."));
      };
      request.onsuccess = () => resolve(request.result);
    });
    try {
      signal?.throwIfAborted();
      return await new Promise((resolve, reject) => {
        const tx = db.transaction(storeName, mode, { durability: "strict" });
        let result;
        let cause;
        const abort = () => {
          try { tx.abort(); }
          catch (error) { if (error.name !== "InvalidStateError") throw error; }
        };
        const detach = () => signal?.removeEventListener("abort", abort);
        tx.oncomplete = () => { detach(); resolve(result); };
        tx.onabort = () => { detach(); reject(signal?.reason ?? cause ?? tx.error ?? Error("Save was interrupted.")); };
        signal?.addEventListener("abort", abort, { once: true });
        const store = tx.objectStore(storeName);
        const handle = callback => {
          try { signal?.throwIfAborted(); callback(); }
          catch (error) { cause = error; abort(); }
        };
        handle(() => operation(store, handle, value => { result = value; }));
      });
    } finally {
      db.close();
    }
  }
  return {
    read: (owner, signal) => transact("readonly", signal, (store, handle, result) => {
      const request = store.get(owner);
      request.onsuccess = () => handle(() => result(request.result));
    }),
    create: (entry, signal) => transact("readwrite", signal, store => store.add(entry)),
    save: (expected, current, signal, beforeWrite) => transact("readwrite", signal, (store, handle) => {
      const request = store.get(expected.owner);
      request.onsuccess = () => handle(() => {
        const found = request.result;
        if (found?.current?.sealed !== expected.current.sealed ||
            found.current.revision !== expected.current.revision) {
          throw Error("Another tab saved a newer revision. Lock and reopen to review it.");
        }
        beforeWrite?.();
        store.put({ owner: found.owner, current, previous: found.current });
      });
    })
  };
}
