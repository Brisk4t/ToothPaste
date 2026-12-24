import { useEffect, useRef, useState, useContext } from "react";
import type { MouseEvent, PointerEvent, WheelEvent } from "react";

import { Typography } from "@material-tailwind/react";
import { CommandLineIcon } from "@heroicons/react/24/outline";
import { BLEContext, ConnectionStatus } from "../context/BLEContext";
import { useSettings, SETTING_IDS } from "../context/SettingsContext";
import Keyboard from "../components/Keyboard/Keyboard";
import Touchpad from "../components/inputComponents/touchpad";
import KeyboardMouse from "../components/inputComponents/keyboardMouse";
import { LeftButtonColumn, RightButtonColumn } from "../components/inputComponents/sharedComponents";
import { useInputController } from "../services/inputHandlers/liveCaptureHooks";
import { useComposeMode } from "../services/inputHandlers/useComposeMode";
import { useMousePause } from "../services/inputHandlers/useMousePause";
import { usePointerLock } from "../services/inputHandlers/usePointerLock";
import { useHeldKeys } from "../services/inputHandlers/useHeldKeys";
import { pauseKeyFromCode, pauseKeyLabel } from "../services/keyBindings";
import { supportsHeldKeys } from "../services/packetService/packetFunctions";
import { useIsTouch } from "../services/useIsTouch";
import { useVideoInput } from "../services/useVideoInput";

import { MouseHandler, BUTTON_PRESS, BUTTON_RELEASE } from "../services/inputHandlers/mouseHandler";
import { keyboardHandler } from "../services/inputHandlers/keyboardHandler";

interface Point {
    x: number;
    y: number;
}

interface LiveCaptureProps {
    isFullscreen: boolean; // Navbar hidden, so give the capture area as much room as possible
    onToggleFullscreen: () => void;
    overlayOpen: boolean; // An overlay covers the page, so its keys aren't ours
}

export default function LiveCapture({ isFullscreen, onToggleFullscreen, overlayOpen }: LiveCaptureProps) {
    // Input controller hooks
    const {
        inputRef,
        commandPassthrough,
        setCommandPassthrough,
        handleKeyDown,
        handlePaste,
        handleOnBeforeInput,
        handleCompositionStart,
        handleCompositionEnd,
        handleOnChange,
    } = useInputController();

    const [macMode, setMacMode] = useState(false); // Does WIN key send WIN or COMMAND key
    const [jiggling, setJiggling] = useState(false);
    const [isFocused, setIsFocused] = useState(false); // Track if input is focused
    const [isAutofillFocused, setIsAutofillFocused] = useState(false); // Track if autofill input is focused
    const mobileInputRef = useRef<HTMLInputElement | null>(null); // Ref for mobile input

    // Contexts
    const { status, sendEncrypted, firmwareVersion } = useContext(BLEContext)!;

    // Mouse Vars
    const mouseStartPos = useRef<Point | null>(null);
    const isMouseTracking = useRef(false);
    const lockClickButton = useRef<number | null>(null); // Button of a click that only starts the cursor lock
    const [captureMouse, setCaptureMouse] = useState(false);

    // Streams motion, scroll and clicks to the device; reads sendEncrypted through a ref
    // so the streamer (and its pacing state) survives re-renders
    const sendEncryptedRef = useRef(sendEncrypted);
    sendEncryptedRef.current = sendEncrypted;
    const mouseHandlerRef = useRef<MouseHandler | null>(null);
    if (!mouseHandlerRef.current) {
        mouseHandlerRef.current = new MouseHandler(() => sendEncryptedRef.current);
    }
    const mouseHandler = mouseHandlerRef.current;

    // Mouse sensitivity from the device's settings (percent; 100 until loaded)
    const { getValue } = useSettings();
    const mouseSensitivity = getValue(SETTING_IDS.MOUSE_SENSITIVITY) ?? 100;
    useEffect(() => {
        mouseHandler.setSensitivity(mouseSensitivity / 100);
    }, [mouseHandler, mouseSensitivity]);

    // Touch Vars
    const touchStartPos = useRef<Point | null>(null);
    const isTouching = useRef(false);
    const gestureStartPos = useRef<Point | null>(null); // Where the finger first landed
    const gestureStartTime = useRef(0);
    const gestureMoved = useRef(false); // Finger travelled past TAP_MOVE_TOLERANCE, so it's a drag
    const gestureMultiTouch = useRef(false); // A second finger joined, so it's a scroll
    const lastTapEndTime = useRef(0); // When the last tap lifted (0 = no tap to follow up)
    const dragCandidate = useRef(false); // Touch came soon after a tap: moving it starts a drag
    const dragHold = useRef(false); // Left button held down by a tap-and-drag
    const tapReleaseTimer = useRef<ReturnType<typeof setTimeout> | null>(null); // Pending tap click release
    const TAP_MAX_DURATION = 250; // ms - longer presses aren't taps
    const TAP_MOVE_TOLERANCE = 10; // pixels - finger jitter within this still counts as a tap
    const DOUBLE_TAP_WINDOW = 300; // ms - a touch this soon after a tap lifts can tap-and-drag


    // Drop any pending mouse input when leaving the page
    useEffect(() => () => mouseHandler.reset(), [mouseHandler]);

    // On click logic
    function onMouseDown(e: MouseEvent<HTMLInputElement>) {
        // Already focused without us knowing: no focus event will come, so catch up here
        if (!isFocused && document.activeElement === e.currentTarget) setIsFocused(true);
        if (!isFocused) return; // Only capture when focused

        // This click starts the cursor lock, so keep it from the device
        if (lockOnClick()) {
            lockClickButton.current = e.button;
            return;
        }
        mouseStartPos.current = { x: e.clientX, y: e.clientY };
        isMouseTracking.current = true;

        if (captureMouse) {
            if (e.button == 0) mouseHandler.setButtons(BUTTON_PRESS, 0); // Left press
            if (e.button == 2) {
                e.preventDefault();
                mouseHandler.setButtons(0, BUTTON_PRESS); // Right press
            }
        }
    }

    function onMouseUp(e: MouseEvent<HTMLInputElement>) {
        if (lockClickButton.current === e.button) {
            lockClickButton.current = null;
            return;
        }
        if (!isFocused) return; // Only capture when focused
        if (e.button == 0) mouseHandler.setButtons(BUTTON_RELEASE, 0); // Left release
        if (e.button == 2) {
            e.preventDefault();
            mouseHandler.setButtons(0, BUTTON_RELEASE); // Right release
        }
    }

    function onPointerCancel() {
        isMouseTracking.current = false;
        mouseStartPos.current = null;
    }

    // When a pointer moves
    function onPointerMove(e: PointerEvent<HTMLInputElement>) {
        if (!isFocused || !captureMouse) return; // Only capture when focused and enabled

        // A locked cursor has no position, only movement
        if (lockedRef.current) {
            isMouseTracking.current = false; // Start fresh once unlocked
            if (!pausedRef.current) mouseHandler.addMotion(e.movementX, e.movementY);
            return;
        }

        const rect = inputRef.current!.getBoundingClientRect();
        const inside =
            e.clientX >= rect.left && e.clientX <= rect.right && e.clientY >= rect.top && e.clientY <= rect.bottom;

        if (!inside || pausedRef.current) {
            isMouseTracking.current = false;
            return;
        }

        // If not tracking yet, start tracking
        if (!isMouseTracking.current) {
            mouseStartPos.current = { x: e.clientX, y: e.clientY };
            isMouseTracking.current = true;
            return;
        }

        // Calculate displacement and hand it to the streamer
        const displacementX = e.clientX - mouseStartPos.current!.x;
        const displacementY = e.clientY - mouseStartPos.current!.y;
        mouseHandler.addMotion(displacementX, displacementY);

        // Update start position for next calculation
        mouseStartPos.current = { x: e.clientX, y: e.clientY };
    }


    function onWheel(e: WheelEvent<HTMLInputElement>) {
        if (!isFocused || !captureMouse) return; // Only capture when focused and enabled  
        e.preventDefault(); // Prevent page scrolling

        // Scale down the scroll delta; fractions accumulate in the streamer
        mouseHandler.addScroll(-e.deltaY * 0.01);
    }

    // Handle scroll from the two-finger touchpad gesture (already in wheel steps)
    function onTouchScroll(scrollSteps: number) {
        if (!captureMouse) return;
        mouseHandler.addScroll(scrollSteps);
    }

    // Touch event handlers for mobile touchpad.
    // Works like a laptop touchpad: each tap sends one click, so two quick taps reach the
    // host as a double click. A tap is one finger, lifted quickly, that barely moved.
    // Tap-and-drag: touch again shortly after a tap and move, and the left button is held
    // until the finger lifts. A quick second tap is still a double click.
    function onTouchStart(e: TouchEvent) {
        if (e.touches.length > 1) {
            gestureMultiTouch.current = true; // Second finger down: a scroll, never a tap
            dragCandidate.current = false; // ...and not a tap-and-drag either
            return;
        }

        const touch = e.touches[0];
        const currentPos = { x: touch.clientX, y: touch.clientY };
        touchStartPos.current = currentPos;
        gestureStartPos.current = currentPos;
        gestureStartTime.current = Date.now();
        gestureMoved.current = false;
        gestureMultiTouch.current = false;
        isTouching.current = true;

        dragCandidate.current =
            captureMouse && lastTapEndTime.current !== 0 && Date.now() - lastTapEndTime.current <= DOUBLE_TAP_WINDOW;
        lastTapEndTime.current = 0;
    }

    function onTouchMove(e: TouchEvent) {
        if (!captureMouse || !isTouching.current || !touchStartPos.current) return;
        e.preventDefault();

        // Once a second finger has joined, the gesture is a scroll: don't move the cursor
        // again until every finger lifts (the finger left behind would jump it otherwise)
        if (gestureMultiTouch.current) return;

        const touch = e.touches[0];

        // Hold the cursor still until the finger clearly leaves its landing spot, so jitter
        // during a tap doesn't nudge the cursor (which would also break double-click detection)
        if (!gestureMoved.current) {
            const distanceFromStart = Math.hypot(
                touch.clientX - gestureStartPos.current!.x,
                touch.clientY - gestureStartPos.current!.y
            );
            if (distanceFromStart < TAP_MOVE_TOLERANCE) return;
            gestureMoved.current = true;

            // Tap-and-drag: hold the left button before any of this touch's motion goes out
            if (dragCandidate.current) {
                dragCandidate.current = false;
                // The previous tap's release may still be waiting: send it first so the host
                // sees the click end before the drag's press
                if (tapReleaseTimer.current) {
                    clearTimeout(tapReleaseTimer.current);
                    tapReleaseTimer.current = null;
                    mouseHandler.setButtons(BUTTON_RELEASE, 0);
                }
                mouseHandler.setButtons(BUTTON_PRESS, 0);
                dragHold.current = true;
            }
        }

        // touchStartPos is still the landing spot on the first move past the tolerance,
        // so the held-back distance is sent here in one go
        const displacementX = touch.clientX - touchStartPos.current.x;
        const displacementY = touch.clientY - touchStartPos.current.y;

        // Hand displacement to the streamer for paced reporting
        mouseHandler.addMotion(displacementX, displacementY);

        // Update position for next calculation
        touchStartPos.current = { x: touch.clientX, y: touch.clientY };
    }

    function onTouchEnd(e: TouchEvent) {
        if (e.touches.length > 0) return; // Wait until every finger is lifted

        const isTap =
            e.type === "touchend" && // A cancelled touch is never a tap
            isTouching.current &&
            !gestureMoved.current &&
            !gestureMultiTouch.current &&
            Date.now() - gestureStartTime.current <= TAP_MAX_DURATION;

        isTouching.current = false;
        touchStartPos.current = null;
        gestureStartPos.current = null;

        dragCandidate.current = false;

        // End of a tap-and-drag (or a cancelled one): always let go of the held button
        if (dragHold.current) {
            dragHold.current = false;
            mouseHandler.setButtons(BUTTON_RELEASE, 0);
            return;
        }

        if (isTap && captureMouse) {
            mouseHandler.setButtons(BUTTON_PRESS, 0); // Left click down
            tapReleaseTimer.current = setTimeout(() => {
                tapReleaseTimer.current = null;
                mouseHandler.setButtons(BUTTON_RELEASE, 0); // Left click up
            }, 50);
            // Opens the window for a tap-and-drag (including after a double click's second tap)
            lastTapEndTime.current = Date.now();
        }
    }

    // Button/scroll report from the on-screen mouse buttons
    function sendMouseReport(LClick: number, RClick: number, scrollDelta = 0) {
        mouseHandler.setButtons(LClick, RClick);
        if (scrollDelta) mouseHandler.addScroll(scrollDelta);
    }

    // Helper function to send keyboard shortcuts
    function sendKeyboardShortcut(keySequence: string[]) {
        keyboardHandler.sendKeyboardShortcut(keySequence, sendEncrypted);
    }

    // Desktop compose mode (touch devices have their own composer in the touchpad)
    const isTouch = useIsTouch();
    const compose = useComposeMode({
        inputRef,
        enabled: !isTouch && !overlayOpen,
        canSend: status === ConnectionStatus.ready,
        onSend: sendKeyboardShortcut,
    });

    // Picture from a capture device, shown behind the desktop capture area
    const video = useVideoInput(!isTouch);

    // Holding the pause key lets the mouse move without sending it
    const canCaptureMouse = captureMouse && !isTouch && !overlayOpen;
    const { paused, held, pausedRef, pauseKey } = useMousePause({
        inputRef,
        enabled: canCaptureMouse && !compose.active,
        onDoubleTap: () => {
            setIsFocused(true); // The keys went to the capture area, so it has the focus
            toggleLock();
        },
    });

    // Opt-in: keep the cursor inside the capture area until the pause key is double-tapped again.
    // Holding the key, or using one of the panels, frees the cursor in the meantime. Clicking
    // outside the capture area ends the lock.
    const { lockOn, locked, waiting, lockedRef, toggle: toggleLock, lockOnClick } = usePointerLock({
        targetRef: inputRef,
        enabled: canCaptureMouse,
        focused: isFocused,
        keyHeld: held,
        panelOpen: compose.active || video.menuOpen,
        onEscape: () => keyboardHandler.sendKeyCode("Escape", [], sendEncrypted),
    });

    // Hold keys down on the device for as long as they're held here
    const holdKey = useHeldKeys({
        inputRef,
        enabled: !isTouch && status === ConnectionStatus.ready && !!firmwareVersion && supportsHeldKeys(firmwareVersion),
        suspended: compose.active || overlayOpen,
        commandPassthrough,
        isLocalKey: (code) => code === compose.composeKey || (canCaptureMouse && pauseKeyFromCode(code) === pauseKey),
        sendEncrypted,
    });

    return (
        <div className={`flex flex-col flex-1 w-full p-0 md:p-4 bg-transparent text-text z-10 ${isFullscreen ? "md:px-2 md:pt-1 md:pb-0" : ""}`}>
            <div className="touch:hidden">
                <Keyboard
                    listenerRef={inputRef}
                    deviceStatus={status}
                    showKeyboardToggle={!isFullscreen}
                    slimHistory={isFullscreen}
                />
            </div>

            {/* Mobile Input Area - Visible only on touch devices */}
            <div className="desktop:hidden flex flex-row mt-4 mb-1 rounded-lg transition-all border border-ash min-h-12 bg-ink focus-within:bg-background relative group opacity-50">
                <Typography
                    type="h5"
                    className="flex items-center justify-center opacity-70 pointer-events-none select-none text-white p-4 whitespace-pre-wrap font-light absolute inset-0 z-0 group-focus-within:hidden"
                    aria-hidden="true"
                >
                    <div className="flex items-center gap-2">
                        Tap to focus keyboard
                        <CommandLineIcon className="h-6 w-6 text-white opacity-50" />
                    </div>
                </Typography>

                <Typography
                    type="h5"
                    className="hidden group-focus-within:flex opacity-70 items-center justify-center pointer-events-none select-none text-white p-4 whitespace-pre-wrap font-light absolute inset-0 z-0"
                    aria-hidden="true"
                >
                    {isAutofillFocused ? "Waiting for Password Manager..." : "Capturing inputs..."}
                </Typography>

                <div className="flex-1 flex flex-col justify-center items-center">
                    {/* Mobile input for keyboard capture */}
                    <input
                        id="mobile-capture-input"
                        autoCapitalize="none"
                        type="password"
                        inputMode="text"
                        name="user_input"
                        autoComplete="off"
                        autoCorrect="off"
                        spellCheck="false"
                        ref={mobileInputRef}

                        // Focus handlers
                        onFocus={() => setIsFocused(true)}
                        onBlur={() => setIsFocused(false)}
                        // Keyboard event handlers
                        onKeyDown={(e) => {
                            // Default to backspace for unidentified keys to handle mobile keyboard quirks
                            handleKeyDown(e);
                            mobileInputRef.current!.value = "";
                        }}
                        // IME event handlers
                        onChange={(e) => {
                            handleOnChange(e);
                            mobileInputRef.current!.value = "";
                        }}
                        className="absolute inset-0 opacity-0 cursor-text pointer-events-auto"
                    ></input>

                    {/* Event routing overlay div */}
                    <div
                        className="absolute inset-0 rounded-xl z-5 pointer-events-none"
                    />
                </div>

                {/* Autofill input for password managers */}
                {/* <div className="relative w-10 h-12 flex items-center justify-center border-l border-ash bg-ash focus-within:bg-background">
                    <LockOpenIcon className="h-6 w-6 text-white opacity-50 absolute pointer-events-none z-0" />
                    <input
                        id="mobile-autofill-input"
                        type="password"
                        name="autofill_helper"
                        autoComplete="on"
                        spellCheck="false"

                        onFocus={() => setIsAutofillFocused(true)}
                        onBlur={() => setIsAutofillFocused(false)}
                        onKeyDown={handleKeyDown}
                        onKeyUp={handleKeyUp}
                        onPaste={handlePaste}
                        onBeforeInput={handleOnBeforeInput}
                        onChange={handleOnChange}
                        onCompositionStart={handleCompositionStart}
                        onCompositionEnd={handleCompositionEnd}
                        className="absolute inset-0 opacity-0 cursor-text pointer-events-auto"
                        placeholder=""
                    ></input>
                </div> */}
            </div>

            {/* Desktop Layout - Hidden on touch devices */}
            <KeyboardMouse
                inputRef={inputRef}
                handleKeyDown={(e) => { if (!holdKey(e)) handleKeyDown(e); }}
                handlePaste={handlePaste}
                handleOnBeforeInput={handleOnBeforeInput}
                handleCompositionStart={handleCompositionStart}
                handleCompositionEnd={handleCompositionEnd}
                handleOnChange={handleOnChange}
                captureMouse={captureMouse}
                setCaptureMouse={setCaptureMouse}
                commandPassthrough={commandPassthrough}
                setCommandPassthrough={setCommandPassthrough}
                jiggling={jiggling}
                setJiggling={setJiggling}
                isFocused={isFocused}
                setIsFocused={setIsFocused}
                status={status}
                sendEncrypted={sendEncrypted}
                onMouseDown={onMouseDown}
                onMouseUp={onMouseUp}
                onPointerCancel={onPointerCancel}
                onPointerMove={onPointerMove}
                onWheel={onWheel}
                sendKeyboardShortcut={sendKeyboardShortcut}
                sendMouseReport={sendMouseReport}
                isFullscreen={isFullscreen}
                onToggleFullscreen={onToggleFullscreen}
                compose={compose}
                video={video}
                mousePaused={paused}
                mouseLocked={lockOn && !waiting}
                lockNeedsClick={waiting}
                cursorHeld={locked}
                pauseKeyName={pauseKeyLabel(pauseKey)}
            />

            {/* Mobile Touchpad Layout - Visible only on touch devices */}
            <Touchpad
                captureMouse={captureMouse}
                commandPassthrough={commandPassthrough}
                onTouchStart={onTouchStart}
                onTouchMove={onTouchMove}
                onTouchEnd={onTouchEnd}
                onSendMouseClick={sendMouseReport}
                onSendKeyboardShortcut={sendKeyboardShortcut}
                onSendScroll={onTouchScroll}
                leftButtonColumn={<LeftButtonColumn status={status} sendEncrypted={sendEncrypted} />}
                rightButtonColumn={<RightButtonColumn
                    captureMouse={captureMouse}
                    setCaptureMouse={setCaptureMouse}
                    commandPassthrough={commandPassthrough}
                    setCommandPassthrough={setCommandPassthrough}
                    jiggling={jiggling}
                    setJiggling={setJiggling}
                    status={status}
                    sendEncrypted={sendEncrypted}
                    sendKeyboardShortcut={sendKeyboardShortcut}
                />}
            />
        </div>
    );
}
