import { useEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';
import { pauseKeyFromCode, useComposeKey, usePauseKey } from '../keyBindings';

const TAP_MAX_MS = 250; // Longest press that counts as a tap
const DOUBLE_TAP_GAP_MS = 300; // Longest wait between the two taps

interface MousePauseOptions {
    inputRef: RefObject<HTMLInputElement | null>;
    enabled: boolean; // Mouse capture is on and nothing else owns the keyboard
    onDoubleTap: () => void;
}

// Holding the pause key stops mouse capture, like lifting a finger off a touchpad.
// `paused` is for drawing; `pausedRef` is up to date inside event handlers.
// `held` follows once the key has been down too long for a tap, and isn't part of a shortcut.
export function useMousePause({ inputRef, enabled, onDoubleTap }: MousePauseOptions) {
    const pauseKey = usePauseKey();
    const composeKey = useComposeKey();
    const onDoubleTapRef = useRef(onDoubleTap);
    onDoubleTapRef.current = onDoubleTap;
    const [paused, setPaused] = useState(false);
    const [held, setHeld] = useState(false);
    const pausedRef = useRef(false);

    useEffect(() => {
        if (!enabled) return;
        let holdTimer: ReturnType<typeof setTimeout> | null = null;
        const cancelHold = () => {
            if (holdTimer) clearTimeout(holdTimer);
            holdTimer = null;
        };
        const update = (value: boolean) => {
            pausedRef.current = value;
            setPaused(value);
            if (!value) {
                cancelHold();
                setHeld(false);
            }
        };

        // Double-tap tracking: when the key went down, and when the tap before it ended
        let downAt: number | null = null;
        let lastTapAt: number | null = null;
        const resetTaps = () => { downAt = lastTapAt = null; };

        const onKeyDown = (e: KeyboardEvent) => {
            if (pauseKeyFromCode(e.code) !== pauseKey) { // Part of a shortcut, not a tap or a hold
                resetTaps();
                cancelHold();
            }
            if (e.target !== inputRef.current || pauseKeyFromCode(e.code) !== pauseKey) return;
            const isFunctionKey = pauseKey === e.code;
            if (isFunctionKey && (e.ctrlKey || e.shiftKey || e.altKey || e.metaKey)) return; // A shortcut for the device
            update(true);
            // Tapping the compose key (one side of a shared modifier) already has a meaning
            if (!e.repeat) {
                downAt = e.code === composeKey ? null : e.timeStamp;
                cancelHold();
                holdTimer = setTimeout(() => setHeld(true), TAP_MAX_MS);
            }
            // Keep the key itself from the device and the browser. Live capture never sends it alone
            // when it's Ctrl, so that can pass (see isLocalKey in useHeldKeys).
            if (pauseKey !== "Control") {
                e.preventDefault();
                e.stopPropagation();
            }
        };
        const onKeyUp = (e: KeyboardEvent) => {
            if (pauseKeyFromCode(e.code) !== pauseKey) return;
            update(false);

            const isTap = downAt !== null && e.timeStamp - downAt <= TAP_MAX_MS;
            const isSecond = isTap && lastTapAt !== null && downAt! - lastTapAt <= DOUBLE_TAP_GAP_MS;
            lastTapAt = isTap && !isSecond ? e.timeStamp : null;
            downAt = null;
            if (isSecond) onDoubleTapRef.current();
        };
        const onBlur = () => update(false); // The release would go to another window

        window.addEventListener("keydown", onKeyDown, true);
        window.addEventListener("keyup", onKeyUp, true);
        window.addEventListener("blur", onBlur);
        window.addEventListener("pointerdown", resetTaps, true); // Ctrl+click isn't a tap
        return () => {
            window.removeEventListener("keydown", onKeyDown, true);
            window.removeEventListener("keyup", onKeyUp, true);
            window.removeEventListener("blur", onBlur);
            window.removeEventListener("pointerdown", resetTaps, true);
            update(false);
        };
    }, [enabled, pauseKey, composeKey, inputRef]);

    return { paused, held, pausedRef, pauseKey };
}
