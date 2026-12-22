import { describe, it, expect } from "vitest";
import { EMPTY_COMPOSITION, isAllowedComposeKey, keysFromEvent, pressKeys, settleEnter } from "./composition";
import { keyboardHandler } from "./keyboardHandler";
import type { EncryptedData } from "../packetService/toothpacket/toothpacket_pb.js";

const event = (key: string, mods: Partial<Record<"ctrlKey" | "shiftKey" | "altKey" | "metaKey", boolean>> = {}) =>
    ({ key, ctrlKey: false, shiftKey: false, altKey: false, metaKey: false, ...mods });

// Press keys in order and return the last result; "wait" lets a pending Enter's time run out
function run(...presses: string[]) {
    let result = { next: EMPTY_COMPOSITION, send: false };
    for (const key of presses) {
        result = key === "wait" ? { next: settleEnter(result.next), send: false } : pressKeys(result.next, [key]);
    }
    return result;
}

describe("compose key choice", () => {
    it("allows only function keys and modifiers", () => {
        for (const code of ["F1", "F9", "F12", "F24", "ControlRight", "ShiftLeft", "AltRight", "MetaLeft"]) expect(isAllowedComposeKey(code)).toBe(true);
        for (const code of ["KeyF", "Digit1", "F0", "F25", "Enter", "Space", "Escape", "Numpad1", "CapsLock", "constructor"]) expect(isAllowedComposeKey(code)).toBe(false);
    });
});

describe("keysFromEvent", () => {
    it("adds held modifiers before the key, without repeating a modifier", () => {
        expect(keysFromEvent(event("C", { ctrlKey: true, shiftKey: true }))).toEqual(["Control", "Shift", "c"]);
        expect(keysFromEvent(event("Control", { ctrlKey: true }))).toEqual(["Control"]);
    });

    it("ignores keys the device can't type", () => {
        for (const key of ["Dead", "CapsLock", "é", "Process"]) expect(keysFromEvent(event(key))).toEqual([]);
    });
});

describe("pressKeys", () => {
    it("adds a single Enter only once its wait is over or another key follows", () => {
        expect(run("Control", "Enter")).toEqual({ next: { keys: ["Control"], enterPending: true }, send: false });
        expect(run("Control", "Enter", "wait").next.keys).toEqual(["Control", "Enter"]);
        expect(run("Control", "Enter", "a").next.keys).toEqual(["Control", "Enter", "a"]);
    });

    it("sends without either Enter on a double press", () => {
        expect(run("Control", "Enter", "Enter")).toEqual({ next: { keys: ["Control"], enterPending: false }, send: true });
    });

    it("keeps an Enter that was composed earlier when sending", () => {
        expect(run("Control", "Enter", "wait", "Enter", "Enter")).toEqual({ next: { keys: ["Control", "Enter"], enterPending: false }, send: true });
    });

    it("doesn't send on Enters split by a key, or with nothing composed", () => {
        expect(run("Enter", "a", "Enter").send).toBe(false);
        expect(run("Enter", "Enter")).toEqual({ next: EMPTY_COMPOSITION, send: false });
    });
});

describe("sendKeyboardShortcut", () => {
    // Collect what would be sent: keycode bytes or text
    function sent(keys: string[]) {
        const out: unknown[] = [];
        keyboardHandler.sendKeyboardShortcut(keys, (payload) => {
            for (const { packetData } of [payload].flat() as EncryptedData[]) {
                if (packetData.case === "keycodePacket") out.push([...packetData.value.code].filter(Boolean));
                if (packetData.case === "keyboardPacket") out.push(packetData.value.message);
            }
        });
        return out;
    }

    it("sends each key with the modifiers", () => {
        expect(sent(["Control", "Alt", "Delete"])).toEqual([[0x80, 0x82, 0xd4]]);
        expect(sent(["Control", "k", "c"])).toEqual([[0x80, 0x6b], [0x80, 0x63]]);
    });

    it("sends modifiers on their own and unmodified characters", () => {
        expect(sent(["Meta"])).toEqual([[0x83]]);
        expect(sent(["Control", "Shift"])).toEqual([[0x80, 0x81]]);
        expect(sent(["a", "Enter"])).toEqual(["a", [0xb0]]);
    });
});
