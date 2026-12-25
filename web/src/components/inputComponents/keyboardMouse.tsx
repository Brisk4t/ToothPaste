import type {
    Dispatch,
    SetStateAction,
    ReactNode,
    RefObject,
    KeyboardEvent,
    ClipboardEvent,
    ChangeEvent,
    CompositionEvent,
    InputEvent as ReactInputEvent,
    MouseEventHandler,
    PointerEventHandler,
    WheelEventHandler,
} from "react";
import { Typography } from "@material-tailwind/react";
import { LeftButtonColumn, RightButtonColumn } from "./sharedComponents";
import { IconToggleButton } from "../shared/buttons";
import ComposePanel from "./ComposePanel";
import { VideoBackground, VideoInputMenu } from "./VideoInputControls";
import { composeKeyLabel } from "../../services/inputHandlers/composition";
import type { ComposeMode } from "../../services/inputHandlers/useComposeMode";
import type { VideoInput } from "../../services/useVideoInput";
import { ConnectionStatus } from "../../context/BLEContext";
import {
    CursorArrowRaysIcon,
    ArrowUpOnSquareStackIcon,
    CursorArrowRippleIcon,
    ArrowDownOnSquareStackIcon,
    ArrowsPointingOutIcon,
    ArrowsPointingInIcon,
    LockClosedIcon,
} from "@heroicons/react/24/outline";

interface StatusMessage {
    text: string;
    icon: ReactNode;
}

const mouseCaptureMessage = (pauseKeyName: string): StatusMessage => ({
    text: `Mouse capture is enabled, hold ${pauseKeyName.toUpperCase()} to pause tracking (hint: use this like 'lifting your finger off a touchpad')`,
    icon: <CursorArrowRaysIcon className="w-5 h-5 text-white" />
});

const LOCK_CLICK_TEXT = "Click here to lock your cursor";

const mouseLockMessage = (locked: boolean, needsClick: boolean, pauseKeyName: string): StatusMessage => ({
    text: needsClick ? LOCK_CLICK_TEXT : locked
        ? `Your cursor is locked in, double-tap ${pauseKeyName.toUpperCase()} to release it`
        : `Double-tap ${pauseKeyName.toUpperCase()} to lock your cursor in here`,
    icon: <LockClosedIcon className="w-5 h-5 text-white" />
});

const STATUS_MESSAGES: Record<string, StatusMessage> = {
    COMMAND_PASSTHROUGH_ON: {
        text: "Keyboard shortcuts will be sent to the remote device",
        icon: <ArrowUpOnSquareStackIcon className="w-5 h-5 text-white" />
    },
    COMMAND_PASSTHROUGH_OFF: {
        text: "Keyboard shortcuts will be used by this device",
        icon: <ArrowDownOnSquareStackIcon className="w-5 h-5 text-white" />
    },
    MOUSE_JIGGLE: {
        text: "Mouse is jiggling to prevent sleep",
        icon: <CursorArrowRippleIcon className="w-5 h-5 text-white" />
    }
};

interface KeyboardMouseProps {
    inputRef: RefObject<HTMLInputElement | null>;
    handleKeyDown: (e: KeyboardEvent<HTMLInputElement>) => void;
    handleKeyUp?: (e: KeyboardEvent<HTMLInputElement>) => void;
    handlePaste: (e: ClipboardEvent<HTMLInputElement>) => void;
    handleOnBeforeInput: (e: ReactInputEvent<HTMLInputElement>) => void;
    handleCompositionStart: (e: CompositionEvent<HTMLInputElement>) => void;
    handleCompositionEnd: (e: CompositionEvent<HTMLInputElement>) => void;
    handleOnChange: (e: ChangeEvent<HTMLInputElement>) => void;
    captureMouse: boolean;
    setCaptureMouse: Dispatch<SetStateAction<boolean>>;
    commandPassthrough: boolean;
    setCommandPassthrough: Dispatch<SetStateAction<boolean>>;
    jiggling: boolean;
    setJiggling: Dispatch<SetStateAction<boolean>>;
    isFocused: boolean;
    setIsFocused: Dispatch<SetStateAction<boolean>>;
    status: ConnectionStatus;
    sendEncrypted: (payload: unknown, prefix?: number) => Promise<void>;
    onMouseDown: MouseEventHandler<HTMLInputElement>;
    onMouseUp: MouseEventHandler<HTMLInputElement>;
    onPointerCancel: PointerEventHandler<HTMLInputElement>;
    onPointerMove: PointerEventHandler<HTMLInputElement>;
    onWheel: WheelEventHandler<HTMLInputElement>;
    sendKeyboardShortcut: (keySequence: string[]) => void;
    sendMouseReport: (leftClick: number, rightClick: number, scrollDelta?: number) => void;
    isFullscreen?: boolean;
    onToggleFullscreen?: () => void; // Omit to leave out the fullscreen button
    compose?: ComposeMode; // Omit to leave out compose mode
    video?: VideoInput; // Omit to leave out the video input
    mousePaused?: boolean; // The pause key is held
    mouseLocked?: boolean; // Cursor lock is on; omit where it can't be locked
    lockNeedsClick?: boolean; // The browser wants a click in the capture area before it locks the cursor
    cursorHeld?: boolean; // The lock is holding the cursor right now, so nothing can be clicked
    pauseKeyName?: string;
}

export default function KeyboardMouse({
    inputRef,
    handleKeyDown,
    handleKeyUp,
    handlePaste,
    handleOnBeforeInput,
    handleCompositionStart,
    handleCompositionEnd,
    handleOnChange,
    captureMouse,
    setCaptureMouse,
    commandPassthrough,
    setCommandPassthrough,
    jiggling,
    setJiggling,
    isFocused,
    setIsFocused,
    status,
    sendEncrypted,
    onMouseDown,
    onMouseUp,
    onPointerCancel,
    onPointerMove,
    onWheel,
    sendKeyboardShortcut,
    sendMouseReport,
    isFullscreen = false,
    onToggleFullscreen,
    compose,
    video,
    mousePaused = false,
    mouseLocked,
    lockNeedsClick = false,
    cursorHeld = false,
    pauseKeyName = "Ctrl",
}: KeyboardMouseProps) {
    const StatusMessagesDisplay = () => {
        const messages: StatusMessage[] = [];
        
        if (captureMouse) {
            messages.push(mouseCaptureMessage(pauseKeyName));
            if (mouseLocked !== undefined) messages.push(mouseLockMessage(mouseLocked, lockNeedsClick, pauseKeyName));
        }
        
        if (commandPassthrough) {
            messages.push(STATUS_MESSAGES.COMMAND_PASSTHROUGH_ON);
        } else {
            messages.push(STATUS_MESSAGES.COMMAND_PASSTHROUGH_OFF);
        }

        if (jiggling) {
            messages.push(STATUS_MESSAGES.MOUSE_JIGGLE);
        }

        return messages.map((msgObj, idx) => (
            <div key={idx} className="flex items-center gap-2 justify-center">
                {msgObj.icon && (
                    <span className="flex-shrink-0">
                        {msgObj.icon}
                    </span>
                )}
                <Typography
                    type="h5"
                    className="font-light font-header"
                    aria-hidden="true"
                >
                    {msgObj.text}
                </Typography>
            </div>
        ));
    };

    // With video showing, keep the picture clear: drop the hint texts, and fade the buttons until
    // they're hovered or the pause key frees the mouse to use them. While the lock holds the
    // cursor they can't be clicked at all, so only the lock indicator stays.
    const showingVideo = !!video?.stream;
    const onlyLockIndicator = showingVideo && cursorHeld;
    const buttonFade = showingVideo && (onlyLockIndicator || !mousePaused) ? "opacity-40 hover:opacity-100" : "";
    const buttonHide = onlyLockIndicator ? "invisible" : "";

    return (
        <div className={`touch:hidden flex flex-col flex-1 my-4 rounded-xl transition-all 
        border border-ash bg-ink
        ${showingVideo ? "focus-within:border-primary" : "focus-within:border-ash"} focus-within:bg-background 
        relative group ${isFullscreen ? "mt-1 mb-2" : ""} ${compose ? "min-h-[344px]" : ""}`}> {/* Tall enough for the button columns */}

            {video && <VideoBackground video={video} />}

            <div className={`absolute top-2 left-2 z-30 transition-opacity ${buttonFade} ${buttonHide}`}>
                <LeftButtonColumn status={status} sendEncrypted={sendEncrypted} />
            </div>

            {/* View buttons. Before the right column so its shortcuts menu opens on top of them */}
            <div className={`absolute bottom-2 right-2 z-30 flex flex-col space-y-2 transition-opacity ${buttonFade} ${buttonHide} has-[#video-input-menu]:opacity-100`}>
                {video && <VideoInputMenu video={video} onClose={() => inputRef.current?.focus()} />}
                {onToggleFullscreen && (
                    <IconToggleButton
                        title={isFullscreen ? "Exit Fullscreen" : "Fullscreen"}
                        toggled={isFullscreen}
                        onClick={onToggleFullscreen}
                        Icon={isFullscreen ? ArrowsPointingInIcon : ArrowsPointingOutIcon}
                        hoverText={isFullscreen ? "Exit Fullscreen" : "Fullscreen"}
                        connectionStatus={ConnectionStatus.ready} // Sends nothing, so it works without a device
                    />
                )}
            </div>

            <div className={`absolute top-2 right-2 z-30 transition-opacity ${buttonFade}`}>
                <RightButtonColumn
                    captureMouse={captureMouse}
                    setCaptureMouse={setCaptureMouse}
                    mouseLocked={mouseLocked}
                    captureButtonOnly={onlyLockIndicator}
                    commandPassthrough={commandPassthrough}
                    setCommandPassthrough={setCommandPassthrough}
                    jiggling={jiggling}
                    setJiggling={setJiggling}
                    status={status}
                    sendEncrypted={sendEncrypted}
                    sendKeyboardShortcut={sendKeyboardShortcut}
                    compose={compose && { active: compose.active, toggle: compose.toggle, keyLabel: composeKeyLabel(compose.composeKey) }}
                />
            </div>

            {/* The compose panel takes the place of the hint texts */}
            {compose?.active && (
                <div className="absolute inset-0 z-20 flex items-end justify-center py-2 px-14 pointer-events-none">
                    <ComposePanel compose={compose} />
                </div>
            )}

            {/* Shown even with the video menu closed, e.g. when the device is unplugged */}
            {video?.error && (
                <div className="absolute top-2 left-14 right-14 z-20 flex justify-center pointer-events-none">
                    <span className="rounded-lg bg-ink border border-ash px-3 py-2 text-orange text-sm font-body text-center">{video.error}</span>
                </div>
            )}

            {showingVideo && !compose?.active && (
                <div className="absolute bottom-2 left-14 right-14 z-20 flex justify-center pointer-events-none select-none group-focus-within:hidden">
                    <span className="rounded-lg bg-ink/80 px-3 py-2 text-text text-sm font-header text-center">Click to start controlling</span>
                </div>
            )}

            {/* The hint texts say this when there's no video */}
            {showingVideo && lockNeedsClick && !compose?.active && (
                <div className="absolute bottom-2 left-14 right-14 z-20 flex justify-center pointer-events-none select-none">
                    <span className="rounded-lg bg-ink/80 px-3 py-2 text-text text-sm font-header text-center">{LOCK_CLICK_TEXT}</span>
                </div>
            )}

            {!showingVideo && !compose?.active && (<>
            <Typography
                type="h5"
                className="flex items-center justify-center opacity-70 pointer-events-none select-none text-white py-4 px-14 whitespace-pre-wrap font-light font-header absolute inset-0 z-0 group-focus-within:hidden"
                aria-hidden="true"
            >
                Click here to start sending keystrokes in real time (kinda...)
            </Typography>

            <div className="hidden group-focus-within:flex opacity-70 items-center justify-center pointer-events-none select-none text-white py-4 px-14 whitespace-pre-wrap absolute inset-0 z-0 text-center flex-col gap-16">
                <Typography
                    type="h5"
                    className="font-light font-header"
                    aria-hidden="true"
                >
                    Capturing inputs...
                </Typography>
            </div>

            <div className="flex opacity-70 items-center justify-center pointer-events-none select-none text-white py-4 whitespace-pre-wrap absolute bottom-4 left-14 right-14 z-20 text-center flex-col gap-8">
                <StatusMessagesDisplay />
            </div>
            </>)}
            
            {/* Hidden input for event capture */}
            <input
                id="live-capture-input"
                ref={inputRef}
                autoCapitalize="none"
                type="text"
                inputMode="text"
                name="user_input"
                autoComplete="off"
                spellCheck="false"
                data-lpignore="true"
                // Focus handlers
                onFocus={() => setIsFocused(true)}
                onBlur={() => setIsFocused(false)}
                // Keyboard event handlers
                onKeyDown={handleKeyDown}
                onKeyUp={handleKeyUp}
                onPaste={handlePaste}
                // Mouse event handlers
                onMouseDown={onMouseDown}
                onMouseUp={onMouseUp}
                onPointerMove={onPointerMove}
                onPointerCancel={onPointerCancel}
                onBeforeInput={handleOnBeforeInput}
                onWheel={onWheel}
                onContextMenu={(e) => e.preventDefault()}
                // IME event handlers
                onChange={handleOnChange}
                onCompositionStart={handleCompositionStart}
                onCompositionUpdate={() => {}}
                onCompositionEnd={handleCompositionEnd}
                // While the mouse drives the remote cursor, hide the local one (optional, in the video menu)
                className={`absolute inset-0 opacity-0 pointer-events-auto ${video?.hideCursor && captureMouse && isFocused && !mousePaused ? "cursor-none" : "cursor-text"}`}
            ></input>

            {/* Event routing overlay div */}
            <div className="absolute inset-0 rounded-xl z-5 pointer-events-none" />
        </div>
    );
}
