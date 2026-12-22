import { useEffect, useRef } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent, RefObject } from 'react';
import { createHeldKeysPacket } from '../packetService/packetFunctions';
import { HeldKeys, isModifierKey } from './heldKeys';
import type { SendEncrypted } from './mouseHandler';

// macOS doesn't report the release of a key while Cmd is down
const IS_MAC = /Mac/.test(navigator.platform);

interface HeldKeysOptions {
    inputRef: RefObject<HTMLInputElement | null>;
    enabled: boolean; // The device is ready and its firmware can hold keys
    suspended: boolean; // Something else takes the keyboard, so let go of everything
    commandPassthrough: boolean;
    isLocalKey: (code: string) => boolean; // Keys with a job in this app, never sent by themselves
    sendEncrypted: SendEncrypted;
}

// Holds keys down on the device for as long as they're down here.
// Returns a keydown handler: true if it took the key, false to leave it to the older tap handling.
export function useHeldKeys({ inputRef, enabled, suspended, commandPassthrough, isLocalKey, sendEncrypted }: HeldKeysOptions) {
    const sendRef = useRef(sendEncrypted);
    sendRef.current = sendEncrypted;
    const heldRef = useRef<HeldKeys | null>(null);
    if (!heldRef.current) {
        heldRef.current = new HeldKeys(({ keys, shiftFromLast }) => sendRef.current(createHeldKeysPacket(keys, shiftFromLast)));
    }
    const held = heldRef.current;

    useEffect(() => {
        if (!enabled) held.forget();
    }, [enabled, held]);

    useEffect(() => {
        if (suspended) held.releaseAll();
    }, [suspended, held]);

    // Listen for releases on the window: other handlers may stop them on the way to the input
    useEffect(() => {
        const input = inputRef.current;
        const releaseAll = () => held.releaseAll();
        const onKeyUp = (e: KeyboardEvent) => {
            if (IS_MAC && e.key === "Meta") held.releaseAll();
            else held.release(e.code);
        };
        window.addEventListener("keyup", onKeyUp, true);
        window.addEventListener("blur", releaseAll);
        input?.addEventListener("blur", releaseAll);
        return () => {
            window.removeEventListener("keyup", onKeyUp, true);
            window.removeEventListener("blur", releaseAll);
            input?.removeEventListener("blur", releaseAll);
            releaseAll();
        };
    }, [held, inputRef]);

    return (e: ReactKeyboardEvent<HTMLInputElement>): boolean => {
        if (!enabled || e.nativeEvent.isComposing || e.key === "AltGraph") return false;

        // The remote computer repeats held keys by itself
        if (e.repeat && held.isDown(e.code)) {
            e.preventDefault();
            return true;
        }

        if (isModifierKey(e.code)) {
            if (isLocalKey(e.code) || (e.key === "Control" && !commandPassthrough)) return false;
        }
        else {
            const isShortcut = e.ctrlKey || e.altKey || e.metaKey || (e.shiftKey && e.key.length > 1);
            if (isShortcut && !commandPassthrough) return false; // For this computer
            if (IS_MAC && e.metaKey) return false; // Tapped, as its release may never come
        }

        if (!held.press(e)) return false;
        e.preventDefault();
        return true;
    };
}
