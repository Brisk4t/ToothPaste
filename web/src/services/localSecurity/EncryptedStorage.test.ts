import { beforeEach, describe, expect, it, vi } from "vitest";
import * as Storage from "../Storage";
import {
    enablePasswordProtection, getAuthScheme, loadBase64, lock, saveBase64, unlockPasswordless, unlockWithPassword,
} from "./EncryptedStorage";

const { values, items } = vi.hoisted(() => ({
    values: new Map<string, string>(), // "client/key" -> encrypted value
    items: new Map<string, string>(), // localStorage
}));

// In-memory stand-in for IndexedDB
vi.mock("../Storage", async (importOriginal) => ({
    ...await importOriginal<typeof import("../Storage")>(),
    saveBase64: async (client: string, key: string, value: string) => { values.set(`${client}/${key}`, value); return true; },
    loadBase64: async (client: string, key: string) => values.get(`${client}/${key}`) ?? null,
    loadAllValues: async () => [...values].map(([path, value]) => {
        const [clientID, key] = path.split("/");
        return { clientID, key, value };
    }),
    replaceValues: vi.fn(async (changes: { clientID: string; key: string; value: string }[]) => {
        for (const { clientID, key, value } of changes) values.set(`${clientID}/${key}`, value);
    }),
}));

// A fast hash in place of Argon2
vi.mock("argon2-wasm-esm", () => ({
    default: {
        ArgonType: { Argon2id: 2 },
        hash: async ({ pass, salt }: { pass: string; salt: Uint8Array }) => ({
            hash: new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(pass + salt.join()))),
        }),
    },
}));

vi.stubGlobal("localStorage", {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => { items.set(key, value); },
    removeItem: (key: string) => { items.delete(key); },
});

describe("enablePasswordProtection", () => {
    // Start in passwordless mode with two saved values
    beforeEach(async () => {
        vi.spyOn(console, "error").mockImplementation(() => {});
        values.clear();
        items.clear();
        lock();
        await unlockPasswordless();
        await saveBase64("device", "sharedSecret", "secret");
        await saveBase64("scripts", "script1", { name: "hello" });
    });

    it("keeps the data, in this session and after unlocking again", async () => {
        await enablePasswordProtection("hunter2");
        expect(await loadBase64("device", "sharedSecret")).toBe("secret");

        lock();
        await expect(unlockWithPassword("wrong")).rejects.toThrow("Incorrect password");
        await unlockWithPassword("hunter2");
        expect(await loadBase64("device", "sharedSecret")).toBe("secret");
        expect(await loadBase64("scripts", "script1")).toEqual({ name: "hello" });
    });

    it("leaves nothing readable without the password", async () => {
        await enablePasswordProtection("hunter2");
        lock();
        await unlockPasswordless();
        expect(await loadBase64("device", "sharedSecret")).toBeNull();
        expect(await loadBase64("scripts", "script1")).toBeNull();
    });

    it("stays passwordless with its data if replacing the values fails", async () => {
        vi.mocked(Storage.replaceValues).mockRejectedValueOnce(new Error("disk full"));
        await expect(enablePasswordProtection("hunter2")).rejects.toThrow("disk full");

        expect(getAuthScheme()).toBe("passwordless");
        expect(await loadBase64("device", "sharedSecret")).toBe("secret");
        lock();
        await unlockPasswordless();
        expect(await loadBase64("scripts", "script1")).toEqual({ name: "hello" });
    });

    it("refuses when a password is already set", async () => {
        await enablePasswordProtection("hunter2");
        await expect(enablePasswordProtection("other")).rejects.toThrow();
    });
});
