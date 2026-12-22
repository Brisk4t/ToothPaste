import { useSyncExternalStore } from 'react';
import { isAllowedComposeKey } from './inputHandlers/composition';

// The key that opens compose mode. It belongs to this browser's keyboard, not to the
// ToothPaste, so it's kept in localStorage instead of the device's settings.
const STORAGE_KEY = 'compose_key';
const DEFAULT_COMPOSE_KEY = 'ControlRight';

const listeners = new Set<() => void>();

function subscribe(onChange: () => void) {
    listeners.add(onChange);
    return () => listeners.delete(onChange);
}

function getComposeKey(): string {
    const stored = localStorage.getItem(STORAGE_KEY);
    return stored && isAllowedComposeKey(stored) ? stored : DEFAULT_COMPOSE_KEY;
}

export function setComposeKey(code: string) {
    if (!isAllowedComposeKey(code)) return;
    localStorage.setItem(STORAGE_KEY, code);
    listeners.forEach((notify) => notify());
}

export const useComposeKey = () => useSyncExternalStore(subscribe, getComposeKey);
