/**
 * EncryptedStorage.ts
 *
 * Provides AES-GCM encryption for IndexedDB storage using HKDF key derivation.
 * Supports two modes:
 * 1. Password-based: Derives key from user password using Argon2
 * 2. Passwordless: Uses a hardcoded insecure key (development only)
 */

import * as Storage from '../Storage';
import argon2 from 'argon2-wasm-esm';
import { getErrorMessage } from '../../lib/utils';

// Session-based encryption key and salt (salt is used for key re-derivation, not secret)
let sessionEncryptionKey: CryptoKey | null = null;
let sessionSalt: Uint8Array | null = null;
let isUnlockedFlag = false;

/**
 * Hash password with Argon2id and import as AES-GCM key
 */
async function argon2ToAesKey(password: string, salt: string | Uint8Array): Promise<CryptoKey> {
    const result = await argon2.hash({
        pass: password,
        salt: salt,
        time: 3,
        mem: 64 * 1024,
        hashLen: 32,
        parallelism: 1,
        type: argon2.ArgonType.Argon2id,
    });

    return await crypto.subtle.importKey(
        "raw",
        result.hash,
        { name: "AES-GCM" },
        false,
        ["encrypt", "decrypt"]
    );
}

/**
 * Load or generate the master salt from localStorage
 */
function loadOrGenerateMasterSalt(): Uint8Array {
    const storedSaltBase64 = localStorage.getItem("__EncryptedStorage_MasterSalt__");
    if (storedSaltBase64) {
        return new Uint8Array(Storage.base64ToArrayBuffer(storedSaltBase64));
    }

    const salt = crypto.getRandomValues(new Uint8Array(16));
    const saltBase64 = Storage.arrayBufferToBase64(salt.buffer);
    localStorage.setItem("__EncryptedStorage_MasterSalt__", saltBase64);
    return salt;
}

/**
 * Create a validation token to verify password correctness on future unlocks.
 * This is a special encrypted value that is stored immediately after successful unlock.
 */
async function createValidationToken(key: CryptoKey): Promise<string> {
    const token = { timestamp: Date.now(), challenge: "password_validated" };
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const encoder = new TextEncoder();
    const data = encoder.encode(JSON.stringify(token));

    const encrypted = await crypto.subtle.encrypt(
        { name: "AES-GCM", iv },
        key,
        data
    );

    const result = new Uint8Array(iv.length + encrypted.byteLength);
    result.set(iv);
    result.set(new Uint8Array(encrypted), iv.length);

    return Storage.arrayBufferToBase64(result.buffer);
}

/**
 * Verify the stored validation token with the current key.
 * Returns true if token exists and decryption succeeds, false otherwise.
 */
async function verifyValidationToken(key: CryptoKey): Promise<boolean | null> {
    try {
        const tokenBase64 = localStorage.getItem("__EncryptedStorage_ValidationToken__");
        if (!tokenBase64) {
            return null; // No token yet, so can't verify
        }

        const encryptedArray = new Uint8Array(Storage.base64ToArrayBuffer(tokenBase64));
        const iv = encryptedArray.slice(0, 12);
        const ciphertext = encryptedArray.slice(12);

        const decrypted = await crypto.subtle.decrypt(
            { name: "AES-GCM", iv },
            key,
            ciphertext
        );

        const decoder = new TextDecoder();
        const token = JSON.parse(decoder.decode(decrypted));
        return token.challenge === "password_validated";
    } catch {
        return false; // If decryption fails, password is wrong
    }
}

/**
 * Derive AES-GCM key from password using Argon2id and a specific salt.
 */
async function deriveAesKey(password: string, salt: Uint8Array | null = null): Promise<CryptoKey> {
    try {
        if (!salt) {
            salt = loadOrGenerateMasterSalt();
        }
        return await argon2ToAesKey(password, salt);
    } catch (error) {
        console.error("[EncryptedStorage] Failed to derive key:", error);
        throw new Error("Failed to derive key from password: " + getErrorMessage(error));
    }
}

/**
 * Derive AES-GCM key and return with salt.
 * Used during unlock to get both the key and the salt for the session.
 */
async function deriveAesKeyWithSalt(password: string): Promise<{ aesKey: CryptoKey; salt: Uint8Array }> {
    const salt = loadOrGenerateMasterSalt();
    const aesKey = await deriveAesKey(password, salt);
    return { aesKey, salt };
}

/**
 * Derive encryption key from insecure-key (passwordless mode).
 * This will be replaced with high-entropy IKM in production.
 */
async function deriveInsecureKey(): Promise<CryptoKey> {
    const ikm = "insecure-key";

    const keyMaterial = await crypto.subtle.importKey(
        "raw",
        new TextEncoder().encode(ikm),
        "HKDF",
        false,
        ["deriveKey"]
    );

    return await crypto.subtle.deriveKey(
        {
            name: "HKDF",
            hash: "SHA-256",
            salt: new TextEncoder().encode("toothpaste-salt"),
            info: new TextEncoder().encode("toothpaste-encryption-v1"),
        },
        keyMaterial,
        {
            name: "AES-GCM",
            length: 256,
        },
        false,
        ["encrypt", "decrypt"]
    );
}

/**
 * Unlock the storage with a password using Argon2id.
 * Validates the password by checking the stored validation token.
 * Fails immediately if password is incorrect.
 * @throws {Error} If password is incorrect
 */
export async function unlockWithPassword(password: string): Promise<{ success: true }> {
    try {
        const { aesKey, salt } = await deriveAesKeyWithSalt(password);

        // Verify password by checking validation token
        const validationResult = await verifyValidationToken(aesKey);

        // If token exists and verification failed, password is wrong
        if (validationResult === false) {
            throw new Error("Incorrect password");
        }

        // If no token exists yet, create one (first unlock)
        if (validationResult === null) {
            const tokenBase64 = await createValidationToken(aesKey);
            localStorage.setItem("__EncryptedStorage_ValidationToken__", tokenBase64);
        }

        sessionEncryptionKey = aesKey;
        sessionSalt = salt;
        isUnlockedFlag = true;
        localStorage.setItem("__EncryptedStorage_AuthScheme__", AuthScheme.PASSWORD);
        return { success: true };
    } catch (error) {
        console.error("[EncryptedStorage] Password unlock failed:", getErrorMessage(error));
        throw error;
    }
}

/**
 * Unlock the storage in passwordless mode (uses insecure-key).
 * Stub function for development/testing only.
 */
export async function unlockPasswordless(): Promise<boolean> {
    try {
        sessionEncryptionKey = await deriveInsecureKey();
        isUnlockedFlag = true;
        localStorage.setItem("__EncryptedStorage_AuthScheme__", AuthScheme.PASSWORDLESS);
        return true;
    } catch (error) {
        console.error("[EncryptedStorage] Passwordless unlock failed:", error);
        throw error;
    }
}

/**
 * Legacy unlock function (for backward compatibility).
 * Now calls unlockPasswordless.
 */
export async function unlock(): Promise<boolean> {
    return unlockPasswordless();
}

/**
 * Switch from passwordless mode to a password, keeping the stored data.
 * Everything is encrypted again with the password's key; the session stays unlocked.
 * @throws {Error} If it fails. Storage is then still passwordless, with its data intact.
 */
export async function enablePasswordProtection(password: string): Promise<void> {
    if (!isUnlockedFlag || getAuthScheme() !== AuthScheme.PASSWORDLESS) {
        throw new Error("Storage must be unlocked in passwordless mode");
    }

    // Derive the new key from a fresh salt
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const newKey = await deriveAesKey(password, salt);
    const token = await createValidationToken(newKey);
    const oldKey = sessionEncryptionKey;

    // Save the salt before anything is encrypted with it, or the data could never be read again.
    // Until the data is replaced below, decryptValue still reads it with the passwordless key.
    localStorage.setItem("__EncryptedStorage_MasterSalt__", Storage.arrayBufferToBase64(salt.buffer));
    localStorage.setItem("__EncryptedStorage_ValidationToken__", token);
    localStorage.setItem("__EncryptedStorage_AuthScheme__", AuthScheme.PASSWORD);
    sessionEncryptionKey = newKey;
    sessionSalt = salt;

    try {
        // Encrypt every stored value again, then replace them all at once
        const stored = await Storage.loadAllValues();
        const changes = await Promise.all(stored.map(async ({ clientID, key, value }) => ({
            clientID,
            key,
            oldValue: value,
            value: await encryptValue(await decryptValue(value, null, null), newKey),
        })));
        await Storage.replaceValues(changes);
    } catch (error) {
        // Nothing was replaced, so go back to passwordless mode
        sessionEncryptionKey = oldKey;
        sessionSalt = null;
        localStorage.setItem("__EncryptedStorage_AuthScheme__", AuthScheme.PASSWORDLESS);
        localStorage.removeItem("__EncryptedStorage_MasterSalt__");
        localStorage.removeItem("__EncryptedStorage_ValidationToken__");
        console.error("[EncryptedStorage] Enabling password protection failed:", getErrorMessage(error));
        throw error;
    }
}

/**
 * Lock the storage by clearing the cached encryption key and salt.
 */
export function lock(): void {
    isUnlockedFlag = false;
    sessionEncryptionKey = null;
    sessionSalt = null;
}

/**
 * Storage consistency states
 */
export const StorageConsistency = {
    VALID: 'valid',              // Both localStorage and IndexedDB consistent
    CORRUPTED: 'corrupted',      // Partial data exists (mismatch)
    EMPTY: 'empty',              // No storage data (virgin state)
} as const;
export type StorageConsistency = typeof StorageConsistency[keyof typeof StorageConsistency];

/**
 * Stored authentication schemes (persisted in localStorage)
 */
export const AuthScheme = {
    PASSWORD: 'password',          // Password-protected
    PASSWORDLESS: 'passwordless',  // Passwordless mode
} as const;
export type AuthScheme = typeof AuthScheme[keyof typeof AuthScheme];

/**
 * Verify localStorage and IndexedDB consistency
 */
export async function verifyStorageConsistency(): Promise<StorageConsistency> {
    try {
        const authScheme = localStorage.getItem("__EncryptedStorage_AuthScheme__");
        const masterSalt = localStorage.getItem("__EncryptedStorage_MasterSalt__");

        // Check if IndexedDB has any data
        const db = await Storage.openDB();
        const tx = db.transaction(Storage.STORE_NAME, "readonly");
        const store = tx.objectStore(Storage.STORE_NAME);
        const countRequest = store.count();

        const hasIndexedDBData = await new Promise<boolean>((resolve) => {
            countRequest.onsuccess = () => resolve(countRequest.result > 0);
            countRequest.onerror = () => resolve(false);
        });

        db.close();

        // Both empty - virgin state
        if (!authScheme && !masterSalt && !hasIndexedDBData) {
            return StorageConsistency.EMPTY;
        }

        // Consistent state - authScheme is set (passwordless doesn't need masterSalt)
        // Password mode will have both authScheme and masterSalt
        // Passwordless mode will have only authScheme
        if (authScheme) {
            return StorageConsistency.VALID;
        }

        // Mangled state - partial data exists (has masterSalt or IndexedDB but no authScheme)
        return StorageConsistency.CORRUPTED;
    } catch (error) {
        console.error("[EncryptedStorage] Error verifying consistency:", error);
        return StorageConsistency.CORRUPTED;
    }
}

/**
 * Completely reset storage to virgin state
 * Use this when storage is corrupted
 */
export async function resetStorageCompletely(): Promise<void> {
    try {
        // Close any open database connections
        lock();

        // Delete the entire database
        await Storage.deleteDatabase();

        // Clear all localStorage auth data
        localStorage.removeItem("__EncryptedStorage_MasterSalt__");
        localStorage.removeItem("__EncryptedStorage_ValidationToken__");
        localStorage.removeItem("__EncryptedStorage_AuthScheme__");

        console.log("[EncryptedStorage] Storage completely reset");
    } catch (error) {
        console.error("[EncryptedStorage] Error resetting storage:", error);
        throw error;
    }
}

/**
 * Clear the master salt and validation token (for intentional password reset/change).
 * Warning: This will clear all stored data and require re-entering password on next unlock.
 */
export async function clearMasterSalt(): Promise<void> {
    return resetStorageCompletely();
}

/**
 * Encrypt a value using AES-GCM, with the session key unless another is given.
 * @returns Base64-encoded encrypted data (IV + ciphertext only)
 */
async function encryptValue(value: unknown, key: CryptoKey | null = sessionEncryptionKey): Promise<string> {
    if (!key) {
        throw new Error("Storage not unlocked. Call unlockWithPassword() first.");
    }

    const iv = crypto.getRandomValues(new Uint8Array(12));
    const encoder = new TextEncoder();
    const data = encoder.encode(JSON.stringify(value));

    const encrypted = await crypto.subtle.encrypt(
        { name: "AES-GCM", iv },
        key,
        data
    );

    // Combine IV + encrypted data, then base64 encode
    // Salt is stored separately in IndexedDB, not with the encrypted data
    const result = new Uint8Array(iv.length + encrypted.byteLength);
    result.set(iv);
    result.set(new Uint8Array(encrypted), iv.length);

    return Storage.arrayBufferToBase64(result.buffer);
}

/**
 * Decrypt a value using AES-GCM.
 * Can use either the session key (fast path) or re-derive a key (if password+salt provided).
 * Falls back to passwordless key if decryption fails (backwards compatibility).
 * @param password - Password for key derivation. If null, uses sessionEncryptionKey
 * @param salt - Salt for key derivation. Only needed if password is provided
 */
async function decryptValue(encryptedBase64: string, password: string | null, salt: Uint8Array | null): Promise<unknown> {
    try {
        const encryptedArray = new Uint8Array(Storage.base64ToArrayBuffer(encryptedBase64));

        if (encryptedArray.length < 13) {
            throw new Error(`Encrypted data too short: need at least 13 bytes (12 IV + 1 ciphertext), got ${encryptedArray.length}`);
        }

        const iv = encryptedArray.slice(0, 12);
        const ciphertext = encryptedArray.slice(12);

        // Determine which key to use
        let decryptionKey: CryptoKey;
        if (password && salt) {
            decryptionKey = await deriveAesKey(password, salt);
        } else {
            if (!sessionEncryptionKey) {
                throw new Error("Storage not unlocked. Call unlockWithPassword() first.");
            }
            decryptionKey = sessionEncryptionKey;
        }

        try {
            const decrypted = await crypto.subtle.decrypt(
                { name: "AES-GCM", iv },
                decryptionKey,
                ciphertext
            );

            const decoder = new TextDecoder();
            return JSON.parse(decoder.decode(decrypted));
        } catch {
            // Try passwordless fallback for backwards compatibility
            const passwordlessKey = await deriveInsecureKey();
            const decrypted = await crypto.subtle.decrypt(
                { name: "AES-GCM", iv },
                passwordlessKey,
                ciphertext
            );

            const decoder = new TextDecoder();
            return JSON.parse(decoder.decode(decrypted));
        }
    } catch (error) {
        console.error("[EncryptedStorage] Decryption failed:", error);
        throw error;
    }
}

/**
 * Check if storage is currently unlocked
 */
export function isUnlocked(): boolean {
    return isUnlockedFlag;
}

/**
 * Required authentication modes
 */
export const RequiredAuthMode = {
    UNLOCKED: 'unlocked',              // Already unlocked in session
    PASSWORD: 'password',               // Requires password entry
    PASSWORDLESS: 'passwordless',      // Requires passwordless unlock
    CHOOSE: 'choose',                  // User must choose (first time)
} as const;
export type RequiredAuthMode = typeof RequiredAuthMode[keyof typeof RequiredAuthMode];

/**
 * Auto-unlock based on stored auth scheme.
 * Returns:
 *   RequiredAuthMode.UNLOCKED - if already unlocked
 *   RequiredAuthMode.PASSWORDLESS - if passwordless mode is set and successfully unlocked
 *   RequiredAuthMode.PASSWORD - if password mode is set (requires manual password entry)
 *   RequiredAuthMode.CHOOSE - if no auth scheme is set (show both options)
 */
export async function getRequiredAuthMode(): Promise<RequiredAuthMode> {
    // Already unlocked
    if (isUnlockedFlag) {
        return RequiredAuthMode.UNLOCKED;
    }

    const authScheme = getAuthScheme();

    // Auto-unlock passwordless
    if (authScheme === AuthScheme.PASSWORDLESS) {
        try {
            await unlockPasswordless();
            return RequiredAuthMode.UNLOCKED;
        } catch (error) {
            console.error("[EncryptedStorage] Passwordless auto-unlock failed:", error);
            return RequiredAuthMode.PASSWORDLESS;
        }
    }

    // Password mode requires manual input
    if (authScheme === AuthScheme.PASSWORD) {
        return RequiredAuthMode.PASSWORD;
    }

    // No scheme set - show choose screen
    return RequiredAuthMode.CHOOSE;
}

/**
 * Get the stored authentication scheme ("password", "passwordless", or null if not set).
 */
export function getAuthScheme(): string | null {
    return localStorage.getItem("__EncryptedStorage_AuthScheme__");
}

/**
 * Check if passwordless mode is available (i.e., has been used before).
 */
export function hasPasswordlessMode(): boolean {
    return getAuthScheme() === "passwordless";
}

/**
 * Check if password mode is available (i.e., has been used before).
 */
export function hasPasswordMode(): boolean {
    return getAuthScheme() === "password";
}

/**
 * Get the current session salt (needed for storing with encrypted data)
 */
export function getSessionSalt(): Uint8Array | null {
    return sessionSalt;
}

/**
 * Save encrypted base64 data to IndexedDB
 */
export async function saveBase64(clientID: string, key: string, value: unknown): Promise<boolean> {
    const encryptedValue = await encryptValue(value);
    return Storage.saveBase64(clientID, key, encryptedValue);
}

/**
 * Load and decrypt base64 data from IndexedDB
 * Uses the session key (derived at unlock time).
 */
export async function loadBase64(clientID: string, key: string): Promise<unknown | null> {
    try {
        const storedValue = await Storage.loadBase64(clientID, key);

        if (storedValue === null) {
            return null;
        }

        if (!sessionEncryptionKey) {
            throw new Error("Storage not unlocked. Call unlockWithPassword() first.");
        }

        return await decryptValue(storedValue, null, null);
    } catch (error) {
        console.error("[EncryptedStorage] Failed to decrypt key " + key + ":", getErrorMessage(error));
        return null;
    }
}

/**
 * Delete a specific key from a client's encrypted data in IndexedDB
 */
export async function deleteBase64(clientID: string, key: string): Promise<boolean> {
    return Storage.deleteBase64(clientID, key);
}

/**
 * Check if device keys exist
 */
export async function keyExists(clientID: string): Promise<boolean> {
    return Storage.keyExists(clientID);
}

/**
 * Export utilities from Storage
 */
export const arrayBufferToBase64 = Storage.arrayBufferToBase64;
export const base64ToArrayBuffer = Storage.base64ToArrayBuffer;
export const base64urlToArrayBuffer = Storage.base64urlToArrayBuffer;
export const openDB = Storage.openDB;
