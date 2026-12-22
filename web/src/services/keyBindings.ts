import { useSyncExternalStore } from 'react';
import { composeKeyLabel, isAllowedComposeKey, isModifierCode } from './inputHandlers/composition';

// Live capture's own keys. They belong to this browser's keyboard, not to the ToothPaste,
// so they're kept in localStorage instead of the device's settings.

const listeners = new Set<() => void>();

function subscribe(onChange: () => void) {
    listeners.add(onChange);
    return () => listeners.delete(onChange);
}

// One stored key, falling back to its default when unset or no longer valid
function createBinding(storageKey: string, defaultKey: string, isValid: (key: string) => boolean) {
    const get = () => {
        const stored = localStorage.getItem(storageKey);
        return stored && isValid(stored) ? stored : defaultKey;
    };
    const set = (key: string) => {
        localStorage.setItem(storageKey, key);
        listeners.forEach((notify) => notify());
    };
    return { get, set };
}

const PAUSE_LABELS: Record<string, string> = { Control: "Ctrl", Shift: "Shift", Alt: "Alt", Meta: "Win / Cmd" };
const isFunctionKey = (key: string) => isAllowedComposeKey(key) && !isModifierCode(key);

// The pause key is held, so either side of a modifier works: "Control" covers both Ctrl keys.
// Returns null for keys that can't be used.
export function pauseKeyFromCode(code: string): string | null {
    if (isModifierCode(code)) return code.replace(/(Left|Right)$/, "");
    return isFunctionKey(code) ? code : null;
}
export const pauseKeyLabel = (key: string) => PAUSE_LABELS[key] ?? key;

const composeBinding = createBinding('compose_key', 'ControlRight', isAllowedComposeKey);
const pauseBinding = createBinding('pause_key', 'Control', (key) => Object.hasOwn(PAUSE_LABELS, key) || isFunctionKey(key));

export const useComposeKey = () => useSyncExternalStore(subscribe, composeBinding.get);
export const usePauseKey = () => useSyncExternalStore(subscribe, pauseBinding.get);

const NOT_ALLOWED = "Only F1-F24, Ctrl, Shift, Alt and Win / Cmd can be used.";

// Both setters take a KeyboardEvent.code and return why it was refused, or null once saved.
// The keys can share a modifier, since one is tapped and the other held, but not a function key.
export function setComposeKey(code: string): string | null {
    if (!isAllowedComposeKey(code)) return NOT_ALLOWED;
    if (code === pauseBinding.get()) return `${composeKeyLabel(code)} already pauses the mouse.`;
    composeBinding.set(code);
    return null;
}

export function setPauseKey(code: string): string | null {
    const key = pauseKeyFromCode(code);
    if (!key) return NOT_ALLOWED;
    if (key === composeBinding.get()) return `${pauseKeyLabel(key)} already opens compose mode.`;
    pauseBinding.set(key);
    return null;
}
