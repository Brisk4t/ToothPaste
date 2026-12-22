import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HeldKeys } from "./heldKeys";
import type { HeldState, KeyPress } from "./heldKeys";

const CTRL = 0x80, SHIFT = 0x81, SHIFT_RIGHT = 0x85, UP = 0xda;
const press = (code: string, key: string, flags: Partial<KeyPress> = {}): KeyPress =>
    ({ code, key, ctrlKey: false, shiftKey: false, altKey: false, metaKey: false, ...flags });
const chars = (text: string) => [...text].map((c) => c.charCodeAt(0));

describe("HeldKeys", () => {
    let sent: HeldState[];
    let held: HeldKeys;
    const last = () => sent[sent.length - 1];

    beforeEach(() => {
        vi.useFakeTimers();
        sent = [];
        held = new HeldKeys((state) => { sent.push(state); });
    });
    afterEach(() => {
        held.forget();
        vi.useRealTimers();
    });

    it("holds several keys and releases them one by one", () => {
        held.press(press("KeyW", "w"));
        held.press(press("ArrowUp", "ArrowUp"));
        expect(last()).toEqual({ keys: [...chars("w"), UP], shiftFromLast: false });
        held.release("KeyW");
        expect(last().keys).toEqual([UP]);
        held.release("ArrowUp");
        expect(last().keys).toEqual([]);
    });

    it("releases by physical key when the character changed meanwhile", () => {
        held.press(press("ShiftLeft", "Shift", { shiftKey: true }));
        held.press(press("KeyA", "A", { shiftKey: true }));
        held.release("ShiftLeft");
        expect(last()).toEqual({ keys: chars("A"), shiftFromLast: false }); // Plain "a", as on a real keyboard
        held.release("KeyA");
        expect(last().keys).toEqual([]);
    });

    it("lets the newest character decide Shift when typing overlaps", () => {
        held.press(press("ShiftLeft", "Shift", { shiftKey: true }));
        held.press(press("KeyH", "H", { shiftKey: true }));
        held.release("ShiftLeft");
        held.press(press("KeyE", "e"));
        expect(last()).toEqual({ keys: chars("He"), shiftFromLast: true });
    });

    it("keeps both Shift keys apart", () => {
        held.press(press("ShiftLeft", "Shift", { shiftKey: true }));
        held.press(press("ShiftRight", "Shift", { shiftKey: true }));
        expect(last().keys).toEqual([SHIFT, SHIFT_RIGHT]);
        held.release("ShiftLeft");
        expect(last().keys).toEqual([SHIFT_RIGHT]);
    });

    it("adds modifiers that aren't sent themselves only while the key is down", () => {
        held.press(press("KeyC", "c", { ctrlKey: true }));
        expect(last().keys).toEqual([CTRL, ...chars("c")]);
        held.release("KeyC");
        expect(last().keys).toEqual([]);
    });

    it("presses a key again when its release was missed", () => {
        held.press(press("KeyA", "a"));
        held.press(press("KeyA", "a"));
        expect(sent.map((s) => s.keys)).toEqual([chars("a"), [], chars("a")]);
    });

    it("refuses keys the device can't press", () => {
        expect(held.press(press("Digit2", "é"))).toBe(false);
        expect(held.press(press("CapsLock", "CapsLock"))).toBe(false);
        expect(sent).toEqual([]);
    });

    it("keeps the 6 newest keys", () => {
        for (const c of "abcdefg") held.press(press(`Key${c.toUpperCase()}`, c));
        expect(last().keys).toEqual(chars("bcdefg"));
    });

    it("repeats the state while keys are held, and stops after", () => {
        held.press(press("KeyW", "w"));
        vi.advanceTimersByTime(0);
        return Promise.resolve().then(() => {
            vi.advanceTimersByTime(300);
            expect(sent.length).toBe(2);
            held.releaseAll();
            expect(last().keys).toEqual([]);
            const count = sent.length;
            vi.advanceTimersByTime(2000);
            expect(sent.length).toBe(count);
        });
    });
});
