import React from "react";
import {
    PowerIcon,
    PlayPauseIcon,
    SpeakerXMarkIcon,
    ForwardIcon,
    BackwardIcon,
    CursorArrowRaysIcon,
    ArrowUpOnSquareStackIcon,
    CursorArrowRippleIcon,
    EllipsisVerticalIcon,
    PencilSquareIcon,
    ChevronLeftIcon,
    ChevronRightIcon,
} from "@heroicons/react/24/outline";
import type { Dispatch, SetStateAction } from "react";
import { MediaToggleButton, IconToggleButton } from "../shared/buttons";
import type { KeySequenceButton } from "../shared/buttons";
import { keyboardHandler } from "../../services/inputHandlers/keyboardHandler";
import type { SendEncrypted } from "../../services/inputHandlers/mouseHandler";
import { createMouseJigglePacket } from "../../services/packetService/packetFunctions";
import type { ConnectionStatus } from "../../context/BLEContext";

// Heroicons has no volume up/down icons, so these draw its speaker (from SpeakerXMarkIcon)
// with a plus or minus in place of the X
const SPEAKER_PATH = "M6.75 8.25l4.72-4.72a.75.75 0 0 1 1.28.53v15.88a.75.75 0 0 1-1.28.53l-4.72-4.72H4.51c-.88 0-1.704-.507-1.938-1.354A9.009 9.009 0 0 1 2.25 12c0-.83.112-1.633.322-2.396C2.806 8.756 3.63 8.25 4.51 8.25H6.75Z";

function SpeakerIcon({ className, symbolPath }: { className?: string; symbolPath: string }) {
    return (
        <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" aria-hidden="true" className={className}>
            <path strokeLinecap="round" strokeLinejoin="round" d={`${symbolPath}${SPEAKER_PATH}`} />
        </svg>
    );
}

function SpeakerPlusIcon({ className }: { className?: string }) {
    return <SpeakerIcon className={className} symbolPath="M19.5 9.75v4.5M17.25 12h4.5" />;
}

function SpeakerMinusIcon({ className }: { className?: string }) {
    return <SpeakerIcon className={className} symbolPath="M17.25 12h4.5" />;
}

// Cursor with a padlock, in the Heroicons outline style (it has no such icon)
export function CursorLockIcon({ className }: { className?: string }) {
    return (
        <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" aria-hidden="true" className={className}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M3 3l5 13.5 2.5-6L16.5 8 3 3ZM14.25 16v-1.75a2.25 2.25 0 0 1 4.5 0V16M13.25 16h6.5a.75.75 0 0 1 .75.75v3.5a.75.75 0 0 1-.75.75h-6.5a.75.75 0 0 1-.75-.75v-3.5a.75.75 0 0 1 .75-.75Z" />
        </svg>
    );
}

// Shortcut definitions
export const SHORTCUTS_MENU: KeySequenceButton[] = [
    { label: "Ctrl+A", keys: ["Control", "a"] },
    { label: "Ctrl+C", keys: ["Control", "c"] },
    { label: "Ctrl+V", keys: ["Control", "v"] },
    { label: "Ctrl+X", keys: ["Control", "x"] },
    { label: "Ctrl+Z", keys: ["Control", "z"] },
    { label: "Ctrl+Y", keys: ["Control", "y"] },
    { label: "Ctrl+S", keys: ["Control", "s"] },
    { label: "Ctrl+Alt+Del", keys: ["Control", "Alt", "Delete"] },
    { label: "Ctrl+Shift+Esc", keys: ["Control", "Shift", "Escape"] },
    { label: "Alt+Tab", keys: ["Alt", "Tab"] },
    { label: "Win+V", keys: ["Meta", "v"] },
    { label: "Win+Shift+S", keys: ["Meta", "Shift", "s"] },
];

interface KeyComposerButton {
    label: string;
    key: string;
    type: "modifier" | "common" | "navigation";
}

// Key composition buttons for building custom key combos
export const KEY_COMPOSER_BUTTONS: KeyComposerButton[] = [
    // Pg1
    { label: "Ctrl", key: "Control", type: "modifier" },
    { label: "Shift", key: "Shift", type: "modifier" },
    { label: "Alt", key: "Alt", type: "modifier" },
    { label: "Win", key: "Meta", type: "modifier" },
    { label: "Tab", key: "Tab", type: "common" },

    // Pg2
    { label: "↑", key: "ArrowUp", type: "navigation" },
    { label: "↓", key: "ArrowDown", type: "navigation" },
    { label: "←", key: "ArrowLeft", type: "navigation" },
    { label: "→", key: "ArrowRight", type: "navigation" },
    { label: "Esc", key: "Escape", type: "common" },

    // Pg3
    { label: "Home", key: "Home", type: "common" },
    { label: "End", key: "End", type: "common" },
    { label: "PgUp", key: "PageUp", type: "common" },
    { label: "PgDn", key: "PageDown", type: "common" },
    { label: "Del", key: "Delete", type: "common" },

    // Pg4
    { label: "Enter", key: "Enter", type: "common" },
];

/**
 * Key composition component that allows users to build custom key combinations
 * by selecting modifier and navigation keys, then sending them
 * Uses carousel-style swiping to limit buttons per slide
 * In direct mode each tap sends its key immediately instead of adding it to the combination
 */
export function KeyComposer({ onSendKeyboardShortcut }: { onSendKeyboardShortcut: (keySequence: string[]) => void }) {
    const [selectedKeys, setSelectedKeys] = React.useState<string[]>([]);
    const [directMode, setDirectMode] = React.useState(false);
    const [currentSlide, setCurrentSlide] = React.useState(0);
    const pointerStart = React.useRef({ x: 0, y: 0 });
    const composerRef = React.useRef<HTMLDivElement | null>(null);
    const wasSwipe = React.useRef(false);
    const SWIPE_THRESHOLD = 50;
    const ASPECT_RATIO = 2;
    const BUTTONS_PER_SLIDE = 5;

    // Organize buttons into slides
    const buttonSlides = React.useMemo(() => {
        const slides: KeyComposerButton[][] = [];
        for (let i = 0; i < KEY_COMPOSER_BUTTONS.length; i += BUTTONS_PER_SLIDE) {
            slides.push(KEY_COMPOSER_BUTTONS.slice(i, i + BUTTONS_PER_SLIDE));
        }
        return slides;
    }, []);

    const toggleKey = (key: string) => {
        setSelectedKeys(prev => {
            if (prev.includes(key)) {
                return prev.filter(k => k !== key);
            } else {
                return [...prev, key];
            }
        });
    };

    const clearKeys = () => {
        setSelectedKeys([]);
    };

    const handleKeyTap = (key: string) => {
        if (wasSwipe.current) return; // Changing slides shouldn't also press the key under the finger
        if (directMode) {
            onSendKeyboardShortcut([key]);
        } else {
            toggleKey(key);
        }
    };

    const toggleDirectMode = () => {
        setDirectMode(prev => !prev);
        clearKeys(); // A half-built combination has no meaning in direct mode
    };

    const sendCombination = () => {
        if (selectedKeys.length > 0) {
            onSendKeyboardShortcut(selectedKeys);
            clearKeys();
        }
    };

    const getDisplayLabel = (key: string) => {
        const button = KEY_COMPOSER_BUTTONS.find(b => b.key === key);
        return button?.label || key;
    };

    const compositionDisplay = selectedKeys.length > 0
        ? selectedKeys.map(getDisplayLabel).join("+")
        : "No keys selected";

    const handlePointerDown = (e: PointerEvent) => {
        pointerStart.current = {
            x: e.clientX,
            y: e.clientY
        };
        wasSwipe.current = false;
    };

    const handlePointerMove = (e: PointerEvent) => {
        const currentX = e.clientX;
        const currentY = e.clientY;

        const deltaX = Math.abs(currentX - pointerStart.current.x);
        const deltaY = Math.abs(currentY - pointerStart.current.y);

        if (deltaX > SWIPE_THRESHOLD && deltaX > deltaY * ASPECT_RATIO) {
            wasSwipe.current = true;
        }
    };

    const handlePointerUp = (e: PointerEvent) => {
        const endX = e.clientX;
        const diff = pointerStart.current.x - endX;

        if (wasSwipe.current) {
            if (diff > 0) {
                // Swiped left - go to next slide
                setCurrentSlide((prev) => (prev + 1) % buttonSlides.length);
            } else {
                // Swiped right - go to previous slide
                setCurrentSlide((prev) => (prev - 1 + buttonSlides.length) % buttonSlides.length);
            }
        }
    };

    // Attach pointer listeners
    React.useEffect(() => {
        const composer = composerRef.current;
        if (!composer) return;

        composer.addEventListener("pointerdown", handlePointerDown);
        composer.addEventListener("pointermove", handlePointerMove);
        composer.addEventListener("pointerup", handlePointerUp);

        return () => {
            composer.removeEventListener("pointerdown", handlePointerDown);
            composer.removeEventListener("pointermove", handlePointerMove);
            composer.removeEventListener("pointerup", handlePointerUp);
        };
    }, [buttonSlides.length]);

    return (
        <div 
            ref={composerRef}
            className="flex flex-col bg-none border border-2 border-ash border-b-0 border-x-0 relative select-none"
            style={{ touchAction: 'pan-y' }}
        >
            {/* Key Composer Buttons Carousel */}
            <div className="flex min-h-14 w-full overflow-hidden relative">
                {/* Left Chevron */}
                {buttonSlides.length > 1 && (
                    <button
                        onClick={() => setCurrentSlide((prev) => (prev - 1 + buttonSlides.length) % buttonSlides.length)}
                        className="absolute left-0 top-1/2 -translate-y-1/2 z-10 p-1 bg-none text-dust rounded transition-all cursor-pointer"
                    >
                        <ChevronLeftIcon className="h-5 w-5" />
                    </button>
                )}

                <div
                    className="flex transition-transform duration-300 ease-out w-full"
                    style={{ transform: `translateX(calc(-${currentSlide} * 100%))` }}
                >
                    {buttonSlides.map((slide, slideIdx) => (
                        <div key={slideIdx} className="flex flex-shrink-0 w-full overflow-hidden">
                            {slide.map((button, btnIdx) => (
                                <React.Fragment key={button.key}>
                                    <button
                                        onClick={() => handleKeyTap(button.key)}
                                        className={`min-h-14 flex justify-center items-center flex-1 min-w-0 transition-colors cursor-pointer select-none overflow-hidden ${
                                            selectedKeys.includes(button.key)
                                                ? "bg-primary text-white"
                                                : `bg-none text-text hover:bg-white hover:text-ink ${directMode ? "active:bg-primary active:text-white" : ""}`
                                        }`}
                                    >
                                        <span className="text-sm font-medium text-center px-1 line-clamp-1">{button.label}</span>
                                    </button>
                                    
                                    {btnIdx < slide.length - 1 && (
                                        <div className="w-px bg-ash" />
                                    )}
                                </React.Fragment>
                            ))}
                        </div>
                    ))}
                </div>

                {/* Right Chevron */}
                {buttonSlides.length > 1 && (
                    <button
                        onClick={() => setCurrentSlide((prev) => (prev + 1) % buttonSlides.length)}
                        className="absolute right-0 top-1/2 -translate-y-1/2 z-10 p-1 bg-none text-dust rounded transition-all cursor-pointer"
                    >
                        <ChevronRightIcon className="h-5 w-5" />
                    </button>
                )}
            </div>

            {/* Slide indicators */}
            {buttonSlides.length > 1 && (
                <div className="absolute top-0 right-2 flex gap-1 py-1 pointer-events-none">
                    {buttonSlides.map((_, idx) => (
                        <div
                            key={idx}
                            className={`h-1 w-2 rounded-full transition-colors ${
                                idx === currentSlide ? "bg-white" : "bg-ash"
                            }`}
                        />
                    ))}
                </div>
            )}

            {/* Composition Display with Controls */}
            <div className="flex border-t border-ash rounded-b-xl">
                {/* Direct mode toggle */}
                <button
                    onClick={toggleDirectMode}
                    aria-pressed={directMode}
                    className={`h-12 px-4 flex justify-center items-center font-medium border-r border-ink transition-colors ${
                        directMode ? "bg-primary text-white" : "bg-ash text-text hover:bg-white hover:text-ink"
                    }`}>Direct
                </button>

                {directMode ? (
                    <div className="flex-1 flex items-center justify-center px-3 py-2 bg-none text-dust font-mono text-md overflow-x-auto whitespace-nowrap">
                        Tap a key to send it
                    </div>
                ) : (
                    <>
                        <button
                            onClick={clearKeys}
                            disabled={selectedKeys.length === 0}
                            className="h-12 px-4 flex justify-center items-center font-medium bg-ash disabled:opacity-50 disabled:cursor-not-allowed text-text hover:bg-white hover:text-ink transition-colors">Clear
                        </button>

                        {/* Composition Text */}
                        <div className="flex-1 flex items-center justify-center px-3 py-2 bg-none text-text font-mono text-md overflow-x-auto whitespace-nowrap">
                            {compositionDisplay}
                        </div>

                        <button
                            onClick={sendCombination}
                            disabled={selectedKeys.length === 0}
                            className={`h-12 px-5 flex justify-center items-center font-medium transition-colors ${
                                selectedKeys.length > 0
                                    ? "bg-primary text-white hover:bg-blue-700 cursor-pointer"
                                    : "bg-ash text-text cursor-not-allowed opacity-50"
                            }`}>Send
                        </button>
                    </>
                )}
            </div>
        </div>
    );
}

interface LeftButtonColumnProps {
    status: ConnectionStatus;
    sendEncrypted: SendEncrypted;
}

export function LeftButtonColumn({ status, sendEncrypted }: LeftButtonColumnProps) {
    return (
        <div className="flex flex-col space-y-2">
            <div>
                <MediaToggleButton
                    title="Play / Pause media"
                    onClick={() => {
                        keyboardHandler.sendControlCode(0x00cd, sendEncrypted);
                    }}
                    Icon={PlayPauseIcon}
                    expandDirection="right"
                    connectionStatus={status}
                />
            </div>
            <div>
                <MediaToggleButton
                    title="Volume Up"
                    onClick={() => {
                        keyboardHandler.sendControlCode(0x00e9, sendEncrypted);
                    }}
                    Icon={SpeakerPlusIcon}
                    expandDirection="right"
                    connectionStatus={status}
                />
            </div>
            <div>
                <MediaToggleButton
                    title="Volume Down"
                    onClick={() => {
                        keyboardHandler.sendControlCode(0x00ea, sendEncrypted);
                    }}
                    Icon={SpeakerMinusIcon}
                    expandDirection="right"
                    connectionStatus={status}
                />
            </div>
            <div>
                <MediaToggleButton
                    title="Mute"
                    onClick={() => {
                        keyboardHandler.sendControlCode(0x00e2, sendEncrypted);
                    }}
                    Icon={SpeakerXMarkIcon}
                    expandDirection="right"
                    connectionStatus={status}
                />
            </div>
            <div>
                <MediaToggleButton
                    title="Next"
                    onClick={() => {
                        keyboardHandler.sendControlCode(0x00b5, sendEncrypted);
                    }}
                    Icon={ForwardIcon}
                    expandDirection="right"
                    connectionStatus={status}
                />
            </div>
            <div>
                <MediaToggleButton
                    title="Previous"
                    onClick={() => {
                        keyboardHandler.sendControlCode(0x00b6, sendEncrypted);
                    }}
                    Icon={BackwardIcon}
                    expandDirection="right"
                    connectionStatus={status}
                />
            </div>
            <div>
                <MediaToggleButton
                    title="Press 'Power' button"
                    Icon={PowerIcon}
                    onClick={() => keyboardHandler.sendControlCode(0x0030, sendEncrypted)}
                    expandDirection="right"
                    connectionStatus={status}
                />
            </div>
        </div>
    );
}

interface RightButtonColumnProps {
    captureMouse: boolean;
    setCaptureMouse: Dispatch<SetStateAction<boolean>>;
    mouseLocked?: boolean; // Cursor lock is on
    captureButtonOnly?: boolean; // Hide everything but the mouse capture button
    commandPassthrough: boolean;
    setCommandPassthrough: Dispatch<SetStateAction<boolean>>;
    jiggling: boolean;
    setJiggling: Dispatch<SetStateAction<boolean>>;
    status: ConnectionStatus;
    sendEncrypted: SendEncrypted;
    sendKeyboardShortcut: (keySequence: string[]) => void;
    // Desktop compose mode; omit to leave out its button
    compose?: { active: boolean; toggle: () => void; keyLabel: string };
}

export function RightButtonColumn({
    captureMouse,
    setCaptureMouse,
    mouseLocked = false,
    captureButtonOnly = false,
    commandPassthrough,
    setCommandPassthrough,
    jiggling,
    setJiggling,
    status,
    sendEncrypted,
    sendKeyboardShortcut,
    compose,
}: RightButtonColumnProps) {
    const [isMenuOpen, setIsMenuOpen] = React.useState(false);

    function CaptureMouseButton() {
        const handleToggle = () => setCaptureMouse((prev) => !prev);

        return (
            <IconToggleButton
                title="Enable / Disable mouse capture"
                toggled={captureMouse}
                toggledClass={mouseLocked ? "bg-primary text-white" : undefined}
                onClick={handleToggle}
                Icon={mouseLocked ? CursorLockIcon : CursorArrowRaysIcon}
                hoverText="Enable / Disable mouse capture"
                connectionStatus={status}
            />
        );
    }

    function CommandPassthroughButton() {
        const handleToggle = () => setCommandPassthrough((prev) => !prev);
        return (
            <IconToggleButton
                title="Capture Shortcuts"
                toggled={commandPassthrough}
                onClick={handleToggle}
                Icon={ArrowUpOnSquareStackIcon}
                hoverText="Capture Shortcuts (e.g. Ctrl+V)"
                connectionStatus={status}
            />
        );
    }

    function MouseJiggleButton() {
        const handleToggle = () => {
            const mouseJigglePacket = createMouseJigglePacket(!jiggling);
            sendEncrypted(mouseJigglePacket);
            setJiggling((prev) => !prev);
        };

        return (
            <IconToggleButton
                title="Start / Stop Mouse Jiggling"
                toggled={jiggling}
                onClick={handleToggle}
                Icon={CursorArrowRippleIcon}
                hoverText="Start / Stop Mouse Jiggling"
                connectionStatus={status}
            />
        );
    }

    function ShortcutsMenuButton() {
        return (
            <div className="relative">
                <IconToggleButton
                    title="Shortcuts Menu"
                    toggled={isMenuOpen}
                    onClick={() => setIsMenuOpen((prev) => !prev)}
                    Icon={EllipsisVerticalIcon}
                    hoverText="Shortcuts"
                    connectionStatus={status}
                />
                {isMenuOpen && (
                    <div
                        className="absolute right-0 top-12 rounded-lg z-50 w-48 max-h-80 overflow-y-auto p-2 border-2 border-ash"
                        style={{ scrollbarColor: "#555 transparent" }}
                        onMouseDown={(e) => e.preventDefault()} // Keep focus on the capture input
                    >
                        <div className="flex flex-col gap-2">
                            {SHORTCUTS_MENU.map((shortcut, idx) => (
                                <button
                                    key={idx}
                                    onClick={() => {
                                        sendKeyboardShortcut(shortcut.keys);
                                        setIsMenuOpen(false);
                                    }}
                                    className="w-full font-header px-4 py-2 text-left text-sm font-medium bg-ink text-text rounded-lg border border-ash hover:bg-white hover:text-ink transition-colors"
                                >
                                    {shortcut.label}
                                </button>
                            ))}
                        </div>
                    </div>
                )}
            </div>
        );
    }

    return (
        <div className="flex flex-col space-y-2">
            <div>
                <CaptureMouseButton />
            </div>
            <div className={`flex flex-col space-y-2 ${captureButtonOnly ? "invisible" : ""}`}>
                <div>
                    <CommandPassthroughButton />
                </div>
                <div>
                    <MouseJiggleButton />
                </div>
                {compose && (
                    <div>
                        <IconToggleButton
                            title="Compose Mode"
                            toggled={compose.active}
                            onClick={compose.toggle}
                            Icon={PencilSquareIcon}
                            hoverText={`Compose Mode (${compose.keyLabel})`}
                            connectionStatus={status}
                        />
                    </div>
                )}
                <div>
                    <ShortcutsMenuButton />
                </div>
            </div>
        </div>
    );
}
