import { HIDMap } from './HIDMap';

// How long an Enter waits for a second one (which sends) before it joins the composition
export const DOUBLE_ENTER_MS = 600;

const MODIFIER_LABELS: Record<string, string> = {
    ControlLeft: "Left Ctrl",
    ControlRight: "Right Ctrl",
    ShiftLeft: "Left Shift",
    ShiftRight: "Right Shift",
    AltLeft: "Left Alt",
    AltRight: "Right Alt",
    MetaLeft: "Left Win / Cmd",
    MetaRight: "Right Win / Cmd",
};

// Compose keys are KeyboardEvent.code values, so left and right modifiers are told apart
export const isModifierCode = (code: string) => Object.hasOwn(MODIFIER_LABELS, code);
export const isAllowedComposeKey = (code: string) => isModifierCode(code) || /^F([1-9]|1\d|2[0-4])$/.test(code);
export const composeKeyLabel = (code: string) => MODIFIER_LABELS[code] ?? code;

type KeyPress = Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'shiftKey' | 'altKey' | 'metaKey'>;

// Names of the keys a press adds: the modifiers held with it, then the key itself.
// Empty for keys the device can't type (dead keys, CapsLock, non-ASCII characters).
export function keysFromEvent(e: KeyPress): string[] {
    const isPrintable = /^[ -~]$/.test(e.key);
    if (!isPrintable && !Object.hasOwn(HIDMap, e.key)) return [];

    const held: string[] = [];
    if (e.ctrlKey) held.push("Control");
    if (e.shiftKey) held.push("Shift");
    if (e.altKey) held.push("Alt");
    if (e.metaKey) held.push("Meta");

    // Lower case, so Caps Lock doesn't add a Shift the user never pressed
    const key = isPrintable ? e.key.toLowerCase() : e.key;
    return held.includes(key) ? held : [...held, key];
}

export interface Composition {
    keys: string[];
    enterPending: boolean; // Enter was pressed, but a second one may still turn it into "send"
}

export const EMPTY_COMPOSITION: Composition = { keys: [], enterPending: false };

// Each key is only in the combination once
const addKeys = (keys: string[], added: string[]) => [...keys, ...added.filter((key) => !keys.includes(key))];

// No second Enter came: the pending one is part of the composition
export const settleEnter = (state: Composition): Composition =>
    state.enterPending ? { keys: addKeys(state.keys, ["Enter"]), enterPending: false } : state;

// Add a key press. An Enter waits as pending; a second one asks to send, and neither is added.
export function pressKeys(state: Composition, pressed: string[]): { next: Composition; send: boolean } {
    if (pressed.length === 1 && pressed[0] === "Enter") {
        return state.enterPending
            ? { next: { ...state, enterPending: false }, send: state.keys.length > 0 }
            : { next: { ...state, enterPending: true }, send: false };
    }
    return { next: { keys: addKeys(settleEnter(state).keys, pressed), enterPending: false }, send: false };
}
