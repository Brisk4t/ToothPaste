/**
 * Storage.ts - Simple IndexedDB storage (no encryption)
 *
 * Provides basic CRUD operations for storing key-value pairs per client
 */

const DB_NAME = "ToothPasteDB";
export const STORE_NAME = "deviceKeys";
const DB_VERSION = 3;

interface ClientRecord {
    clientID: string;
    data: Record<string, string>;
}

// Open or create a new DB store and set the primary key to clientID
export function openDB(): Promise<IDBDatabase> {
    return new Promise((resolve, reject) => {
        const request = indexedDB.open(DB_NAME, DB_VERSION);

        request.onupgradeneeded = () => {
            const db = request.result;
            if (!db.objectStoreNames.contains(STORE_NAME)) {
                db.createObjectStore(STORE_NAME, { keyPath: "clientID" });
            }
        };

        request.onsuccess = () => {
            const db = request.result;

            // Verify all required stores exist
            const hasDeviceKeyStore = db.objectStoreNames.contains(STORE_NAME);

            if (hasDeviceKeyStore) {
                resolve(db);
            } else {
                // Store is missing - database may be corrupted or was deleted
                db.close();

                // Delete the database completely and recreate it
                const deleteRequest = indexedDB.deleteDatabase(DB_NAME);
                deleteRequest.onsuccess = () => {
                    // Wait briefly then retry opening - this will trigger onupgradeneeded
                    setTimeout(() => {
                        openDB().then(resolve).catch(reject);
                    }, 50);
                };
                deleteRequest.onerror = () => {
                    console.error("[Storage] Failed to delete database:", deleteRequest.error);
                    reject(new Error("Failed to recover database: " + deleteRequest.error));
                };
            }
        };

        request.onerror = () => {
            console.error("[Storage] Error opening database:", request.error);
            reject(request.error);
        };
    });
}

// Save value under a given key in the store for a specific client
export async function saveBase64(clientID: string, key: string, value: string): Promise<boolean> {
    // Open the database
    const db = await openDB();
    const tx = db.transaction(STORE_NAME, "readwrite");
    const store = tx.objectStore(STORE_NAME);

    // Wrap the IDbRequest in a promise and get the clientID key's value
    const existing = await new Promise<ClientRecord>((resolve, reject) => {
        const request = store.get(clientID);
        request.onsuccess = () =>
            resolve(request.result ?? { clientID, data: {} });
        request.onerror = () => reject(request.error);
    });

    // Put the new value into the clientID key
    existing.data[key] = value;
    await new Promise<void>((resolve, reject) => {
        const request = store.put(existing);
        request.onsuccess = () => resolve();
        request.onerror = () => reject(request.error);
    });

    return new Promise((resolve, reject) => {
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => reject(tx.error);
    });
}

// Load value for a given client and key
export async function loadBase64(clientID: string, key: string): Promise<string | null> {
    const db = await openDB();
    const tx = db.transaction(STORE_NAME, "readonly");
    const store = tx.objectStore(STORE_NAME);
    const req = store.get(clientID);

    return new Promise((resolve, reject) => {
        req.onsuccess = () => {
            const data: ClientRecord | undefined = req.result;
            resolve(data?.data?.[key] ?? null);
        };
        req.onerror = () => reject(req.error);
    });
}

export interface StoredValue {
    clientID: string;
    key: string;
    value: string;
}

// Load every value of every client
export async function loadAllValues(): Promise<StoredValue[]> {
    const db = await openDB();
    const req = db.transaction(STORE_NAME, "readonly").objectStore(STORE_NAME).getAll();

    return new Promise((resolve, reject) => {
        req.onsuccess = () => {
            db.close();
            const records: ClientRecord[] = req.result;
            resolve(records.flatMap(({ clientID, data }) =>
                Object.entries(data).map(([key, value]) => ({ clientID, key, value }))));
        };
        req.onerror = () => { db.close(); reject(req.error); };
    });
}

// Replace values in one transaction: all of them or none.
// A value that no longer matches `oldValue` was saved again meanwhile, and is kept.
export async function replaceValues(changes: (StoredValue & { oldValue: string })[]): Promise<void> {
    const db = await openDB();
    const tx = db.transaction(STORE_NAME, "readwrite");
    const store = tx.objectStore(STORE_NAME);

    // Group the changes by client, since each client is one record
    const byClient = new Map<string, typeof changes>();
    for (const change of changes) {
        byClient.set(change.clientID, [...(byClient.get(change.clientID) ?? []), change]);
    }

    for (const [clientID, clientChanges] of byClient) {
        const request = store.get(clientID);
        request.onsuccess = () => {
            const record: ClientRecord | undefined = request.result;
            if (!record) return;
            for (const { key, value, oldValue } of clientChanges) {
                if (record.data[key] === oldValue) record.data[key] = value;
            }
            store.put(record);
        };
    }

    return new Promise((resolve, reject) => {
        tx.oncomplete = () => { db.close(); resolve(); };
        tx.onabort = () => { db.close(); reject(tx.error); };
    });
}

/**
 * Delete the entire IndexedDB database
 */
export function deleteDatabase(): Promise<void> {
    return new Promise((resolve, reject) => {
        const deleteRequest = indexedDB.deleteDatabase(DB_NAME);

        deleteRequest.onsuccess = () => {
            console.log("[Storage] Database deleted successfully");
            resolve();
        };

        deleteRequest.onerror = () => {
            console.error("[Storage] Failed to delete database:", deleteRequest.error);
            reject(new Error("Failed to delete database: " + deleteRequest.error));
        };

        deleteRequest.onblocked = () => {
            console.warn("[Storage] Database deletion blocked - close all connections");
        };
    });
}

// Delete a specific key from a client's data
export async function deleteBase64(clientID: string, key: string): Promise<boolean> {
    const db = await openDB();
    const tx = db.transaction(STORE_NAME, "readwrite");
    const store = tx.objectStore(STORE_NAME);

    // Get existing data
    const existing = await new Promise<ClientRecord>((resolve, reject) => {
        const request = store.get(clientID);
        request.onsuccess = () =>
            resolve(request.result ?? { clientID, data: {} });
        request.onerror = () => reject(request.error);
    });

    // Delete the key from data
    delete existing.data[key];

    // Put the updated object back
    await new Promise<void>((resolve, reject) => {
        const request = store.put(existing);
        request.onsuccess = () => resolve();
        request.onerror = () => reject(request.error);
    });

    return new Promise((resolve, reject) => {
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => reject(tx.error);
    });
}

// Check if device keys exist for a client
export async function keyExists(clientID: string): Promise<boolean> {
    try {
        const selfPublicKey = await loadBase64(clientID, "SelfPublicKey");
        const sharedSecret = await loadBase64(clientID, "sharedSecret");
        const peerPublicKey = await loadBase64(clientID, "PeerPublicKey");

        return !!(selfPublicKey && sharedSecret && peerPublicKey);
    } catch (error) {
        console.error("[Storage] Error retrieving keys:", error);
        return false;
    }
}

// Helper: Convert ArrayBuffer to Base64
export function arrayBufferToBase64(buffer: ArrayBufferLike): string {
    let binary = '';
    const bytes = new Uint8Array(buffer);
    for (let i = 0; i < bytes.byteLength; i++) {
        binary += String.fromCharCode(bytes[i]);
    }
    return btoa(binary);
}

// Helper: Convert Base64 to ArrayBuffer
export function base64ToArrayBuffer(base64: string): ArrayBufferLike {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
    }
    return bytes.buffer;
}

// Helper: Convert URL-safe Base64 to ArrayBuffer
export function base64urlToArrayBuffer(base64url: string): ArrayBufferLike {
    // Convert URL-safe base64 to standard base64
    const standardBase64 = base64url
        .replace(/-/g, '+')
        .replace(/_/g, '/');

    return base64ToArrayBuffer(standardBase64);
}
