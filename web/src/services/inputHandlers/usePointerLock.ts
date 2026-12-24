import { useEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';

// Browsers refuse to lock again for about a second after Esc released the lock
const RETRY_DELAY_MS = 1300;
// Time for the window to lose focus, if that's why the lock ended
const FOCUS_CHECK_MS = 50;
// Time for focus to reach the target, since a click that closes a panel focuses it just after
const FOCUS_RETURN_MS = 100;

interface PointerLockOptions {
    targetRef: RefObject<HTMLElement | null>; // Receives all mouse events while locked
    enabled: boolean;
    focused: boolean; // The target has keyboard focus
    keyHeld: boolean; // The pause key frees the cursor for now, but keeps the lock on
    panelOpen: boolean; // So does an open panel, which may also take the focus
    onEscape: () => void;
}

// Keeps the cursor inside the target: hidden, and with no edges to run into.
// `lockOn` is the user's choice; `locked` is whether the browser is holding the cursor right now.
// `waiting` means the browser refused, and needs a click on the target first (see `lockOnClick`).
export function usePointerLock({ targetRef, enabled, focused, keyHeld, panelOpen, onEscape }: PointerLockOptions) {
    const [lockOn, setLockOn] = useState(false);
    const [locked, setLocked] = useState(false);
    const [waiting, setWaiting] = useState(false);
    const lockedRef = useRef(false); // Up to date inside event handlers
    const waitingRef = useRef(false);
    const releasingRef = useRef(false); // We're ending the lock, not the browser
    const onEscapeRef = useRef(onEscape);
    onEscapeRef.current = onEscape;

    // Never hold the cursor without focus: neither the mouse nor the pause key would work
    const shouldLock = lockOn && enabled && focused && !keyHeld && !panelOpen;
    const shouldLockRef = useRef(shouldLock);
    shouldLockRef.current = shouldLock;

    const updateWaiting = (value: boolean) => {
        waitingRef.current = value;
        setWaiting(value);
    };

    const release = () => {
        if (!lockedRef.current) return;
        releasingRef.current = true;
        document.exitPointerLock();
    };

    useEffect(() => {
        const onChange = () => {
            const isLocked = !!document.pointerLockElement && document.pointerLockElement === targetRef.current;
            if (isLocked === lockedRef.current) return;
            lockedRef.current = isLocked;
            setLocked(isLocked);

            if (isLocked) {
                updateWaiting(false);
                if (!shouldLockRef.current) release(); // Granted after we stopped wanting it
                return;
            }

            // The browser ends the lock on Esc and keeps that key press to itself. Report it, unless
            // the lock ended because the window lost focus.
            if (!releasingRef.current) {
                setLockOn(false);
                setTimeout(() => { if (document.hasFocus()) onEscapeRef.current(); }, FOCUS_CHECK_MS);
            }
            releasingRef.current = false;
        };
        document.addEventListener("pointerlockchange", onChange);
        return () => {
            document.removeEventListener("pointerlockchange", onChange);
            if (lockedRef.current) document.exitPointerLock();
        };
    }, [targetRef]);

    // Turning mouse capture off, or leaving for an overlay, turns the lock off too
    useEffect(() => {
        if (!enabled) setLockOn(false);
    }, [enabled]);

    // Focus went elsewhere on the page, so the user left the capture area
    useEffect(() => {
        if (!lockOn || focused || panelOpen) return;
        const timer = setTimeout(() => setLockOn(false), FOCUS_RETURN_MS);
        return () => clearTimeout(timer);
    }, [lockOn, focused, panelOpen]);

    // Take or free the cursor to match
    useEffect(() => {
        if (!shouldLock) {
            release();
            return;
        }
        let retryTimer: ReturnType<typeof setTimeout> | null = null;
        let cancelled = false;
        const lock = async (canRetry: boolean) => {
            try {
                await targetRef.current?.requestPointerLock();
            } catch {
                if (cancelled) return;
                if (!document.hasFocus()) {
                    setLockOn(false);
                    return;
                }
                updateWaiting(true);
                if (canRetry) retryTimer = setTimeout(() => { void lock(false); }, RETRY_DELAY_MS);
            }
        };
        void lock(true);
        return () => {
            cancelled = true;
            if (retryTimer) clearTimeout(retryTimer);
            updateWaiting(false);
        };
    }, [shouldLock, targetRef]);

    // Ask again. If the browser still refuses, keep waiting.
    const askAgain = () => { targetRef.current?.requestPointerLock()?.catch(() => {}); };

    const toggle = () => {
        if (!enabled) return;
        if (waitingRef.current) askAgain();
        else setLockOn((prev) => !prev);
    };

    // Call on mousedown. True if the click was used to start the lock.
    const lockOnClick = () => {
        if (!waitingRef.current) return false;
        askAgain();
        return true;
    };

    return { lockOn, locked, waiting, lockedRef, toggle, lockOnClick };
}
