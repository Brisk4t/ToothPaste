import { useEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';
import { useComposeKey } from '../keyBindings';
import { DOUBLE_ENTER_MS, EMPTY_COMPOSITION, isModifierCode, keysFromEvent, pressKeys, settleEnter } from './composition';
import type { Composition } from './composition';

// A modifier bound as the compose key only counts when tapped, so it can still be held in shortcuts
const TAP_MAX_MS = 400;

interface ComposeModeOptions {
    inputRef: RefObject<HTMLInputElement | null>; // Capture input, focused while composing
    enabled: boolean; // False while something else (an overlay, the touch UI) owns the keyboard
    canSend: boolean; // Device is ready
    onSend: (keys: string[]) => void;
}

export interface ComposeMode {
    active: boolean;
    keys: string[];
    enterPending: boolean; // Waiting to see if a second Enter follows
    composeKey: string;
    canSend: boolean;
    toggle: () => void;
    clear: () => void;
    removeKey: (key: string) => void;
    send: () => void;
}

// Typing into a field that isn't the capture input
function isOtherTextField(target: EventTarget | null, captureInput: HTMLInputElement | null) {
    return target !== captureInput && target instanceof HTMLElement
        && (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName));
}

// Compose mode: collect keys into one combination, then send it in one go
export function useComposeMode({ inputRef, enabled, canSend, onSend }: ComposeModeOptions): ComposeMode {
    const composeKey = useComposeKey();
    const [active, setActive] = useState(false);
    const [composition, setComposition] = useState(EMPTY_COMPOSITION);
    const activeRef = useRef(false); // Mirrors of the state, up to date between renders
    const compositionRef = useRef(EMPTY_COMPOSITION);
    const tapStartRef = useRef<number | null>(null); // Compose modifier went down with nothing pressed since
    const enterTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const heldCodeRef = useRef<string | null>(null); // Last key pressed while composing, until it's released

    const update = (next: Composition) => {
        compositionRef.current = next;
        setComposition(next);
        // A pending Enter joins the composition unless a second one comes in time
        if (enterTimerRef.current) clearTimeout(enterTimerRef.current);
        enterTimerRef.current = next.enterPending
            ? setTimeout(() => update(settleEnter(compositionRef.current)), DOUBLE_ENTER_MS)
            : null;
    };

    // Open or close the panel, always starting from an empty composition
    const setMode = (on: boolean) => {
        activeRef.current = on;
        setActive(on);
        update(EMPTY_COMPOSITION);
        if (on) inputRef.current?.focus();
    };

    const toggle = () => {
        if (activeRef.current || canSend) setMode(!activeRef.current);
    };

    const send = () => {
        const { keys } = settleEnter(compositionRef.current);
        if (!canSend || keys.length === 0) return; // Keep the composition if the device dropped
        onSend(keys);
        setMode(false);
    };

    const handleKeyDown = (e: KeyboardEvent) => {
        if (!enabled || isOtherTextField(e.target, inputRef.current)) return;
        const isActive = activeRef.current;

        // The Enter that sent is still held: its repeats aren't live typing
        if (e.repeat && e.code === heldCodeRef.current) {
            e.preventDefault();
            e.stopPropagation();
            return;
        }

        if (e.code !== composeKey) {
            tapStartRef.current = null; // The compose modifier is being held for a shortcut
        }
        else if (isActive || canSend) {
            if (isModifierCode(composeKey)) {
                if (!e.repeat) tapStartRef.current = e.timeStamp;
                e.preventDefault();
                // Live capture also uses Ctrl to pause the mouse; other modifiers would reach the device
                if (isActive || e.key !== "Control") e.stopPropagation();
                return;
            }
            if (!e.ctrlKey && !e.shiftKey && !e.altKey && !e.metaKey) {
                e.preventDefault();
                e.stopPropagation();
                if (!e.repeat) toggle();
                return;
            }
        }

        if (!isActive) return;

        // Composing: nothing reaches the browser or the device until it's sent
        e.preventDefault();
        e.stopPropagation();
        heldCodeRef.current = e.code;
        const pressed = keysFromEvent(e);
        if (e.repeat || pressed.length === 0) return;
        const { next, send: shouldSend } = pressKeys(compositionRef.current, pressed);
        update(next);
        if (shouldSend) send();
    };

    const handleKeyUp = (e: KeyboardEvent) => {
        if (e.code === heldCodeRef.current) heldCodeRef.current = null;
        if (e.code !== composeKey || tapStartRef.current === null) return;
        const isTap = e.timeStamp - tapStartRef.current <= TAP_MAX_MS;
        tapStartRef.current = null;
        if (!enabled || !isTap) return;
        e.preventDefault();
        toggle();
    };

    // Listen on the window, ahead of the live capture handlers, so the compose key works before the
    // capture area is focused. The handlers go through a ref to always see the latest render.
    const handlersRef = useRef({ handleKeyDown, handleKeyUp });
    handlersRef.current = { handleKeyDown, handleKeyUp };
    useEffect(() => {
        const onKeyDown = (e: KeyboardEvent) => handlersRef.current.handleKeyDown(e);
        const onKeyUp = (e: KeyboardEvent) => handlersRef.current.handleKeyUp(e);
        const onBlur = () => { tapStartRef.current = null; heldCodeRef.current = null; };
        window.addEventListener("keydown", onKeyDown, true);
        window.addEventListener("keyup", onKeyUp, true);
        window.addEventListener("blur", onBlur);
        return () => {
            window.removeEventListener("keydown", onKeyDown, true);
            window.removeEventListener("keyup", onKeyUp, true);
            window.removeEventListener("blur", onBlur);
            if (enterTimerRef.current) clearTimeout(enterTimerRef.current);
        };
    }, []);

    return {
        active,
        keys: composition.keys,
        enterPending: composition.enterPending,
        composeKey,
        canSend,
        toggle,
        clear: () => update(EMPTY_COMPOSITION),
        removeKey: (key) => update({ ...compositionRef.current, keys: compositionRef.current.keys.filter((k) => k !== key) }),
        send,
    };
}
