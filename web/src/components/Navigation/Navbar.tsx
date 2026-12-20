import { useState, useEffect, useRef, useCallback } from "react";
import type { Dispatch, SetStateAction, ChangeEvent, KeyboardEvent } from "react";
import { Typography, Input, Button } from "@material-tailwind/react";
import {
    PlayCircleIcon,
    Bars3Icon,
    XMarkIcon,
    ClipboardIcon,
    PlayIcon,
    LinkIcon,
    ArrowPathIcon,
    ExclamationTriangleIcon,
    QuestionMarkCircleIcon,
    CpuChipIcon,
    SignalSlashIcon,
    SignalIcon,
    Cog6ToothIcon,
} from "@heroicons/react/24/outline";

import { useBLEContext, ConnectionStatus } from "../../context/BLEContext";
import AuthenticationOverlay from "../overlays/AuthenticationOverlay";
import { authStateManager, AuthState } from "../../services/localSecurity/AuthStateManager";
import ToothPaste from "../../assets/ToothPaste.png";
import { createRenamePacket } from "../../services/packetService/packetFunctions";
export function useClickOrLongPress(longPressTime = 2000) {
    const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const [longPressed, setLongPressed] = useState(false);

    const start = useCallback(
        (onLongPress?: () => void) => {
            setLongPressed(false);
            // Start a timeout for long press
            timerRef.current = setTimeout(() => {
                setLongPressed(true);
                if (onLongPress) onLongPress();
            }, longPressTime);
        },
        [longPressTime]
    );

    const cancel = useCallback(() => {
        if (timerRef.current) clearTimeout(timerRef.current);
        timerRef.current = null;
    }, []);

    const end = useCallback(
        (onClick?: () => void) => {
            if (timerRef.current) clearTimeout(timerRef.current);
            timerRef.current = null;
            if (!longPressed && onClick) {
                onClick();
            }
        },
        [longPressed]
    );

    return { start, cancel, end, longPressed };
}

interface EditableDeviceNameProps {
    name: string;
    setName: Dispatch<SetStateAction<string>>;
    isEditing: boolean;
    setIsEditing: Dispatch<SetStateAction<boolean>>;
    isHovering: boolean;
}

function EditableDeviceName({ name, setName, isEditing, setIsEditing, isHovering}: EditableDeviceNameProps) {
    // Once user unfocuses from editing
    const handleBlur = () => {
        setIsEditing(false);
    };

    // Once user presses "Enter" while editing
    const handleKeyPress = (e: KeyboardEvent<HTMLInputElement>) => {
        if (e.key === "Enter") {
            setIsEditing(false);
        }
    };

    return (
        <>
            {isEditing ? (
                // This material-tailwind version's Input has no `label` prop, and its `color`
                // union doesn't include "white" (present in some other version's docs) —
                // pre-existing usage kept as-is.
                <Input
                    label={name}
                    onChange={(e: ChangeEvent<HTMLInputElement>) => setName(e.target.value)}
                    onBlur={handleBlur}
                    onKeyDown={handleKeyPress}
                    className="text-text font-header font-medium normal-case"
                    // @ts-expect-error
                    color="white"
                    size="md"
                    autoFocus
                />
            ) : (
                <div className="relative">
                    {/* This material-tailwind version's Typography `color` union has no "text"
                        (present in some other version's docs) — pre-existing usage kept as-is. */}
                    <Typography
                        type="h6"
                        // @ts-expect-error
                        color="text"
                        className={`text-lg font-header font-medium normal-case transition-opacity duration-1000 ${isHovering ? "opacity-0" : "opacity-100"}`}
                        style={{ cursor: "pointer" }}
                    >
                        {name}
                    </Typography>
                    <Typography
                        type="h6"
                        // @ts-expect-error
                        color="text"
                        className={`text-lg text-text font-header font-medium normal-case transition-opacity duration-1000 absolute inset-0 flex items-center ${isHovering ? "opacity-100" : "opacity-0"}`}
                        style={{ cursor: "pointer" }}
                    >
                        Hold to Rename
                    </Typography>
                </div>
            )}
        </>
    );
}

// Border colour for each connection status, shared by the device button and
// the mobile menu toggle
function statusBorderClass(status: ConnectionStatus): string {
    return (
        {
            [ConnectionStatus.disconnected]: "border-secondary",
            [ConnectionStatus.ready]: "border-primary",
            [ConnectionStatus.connected]: "border-orange",
            [ConnectionStatus.unsupported]: "border-orange",
            [ConnectionStatus.verifying]: "border-blueish animate-pulse",
            [ConnectionStatus.mismatch]: "border-secondary",
        }[status] || "border-orange"
    );
}

interface ConnectionBannerProps {
    onChangeOverlay: (overlay: string | null) => void;
}

// Persistent banner for states that need user action: key mismatch (VERIFY
// timeout or DECRYPT_FAILED) and unpaired device
function ConnectionBanner({ onChangeOverlay }: ConnectionBannerProps) {
    const { status, retryVerify } = useBLEContext()!;

    if (status === ConnectionStatus.mismatch) {
        return (
            <div className="w-full bg-secondary/20 border-b border-secondary px-4 py-2 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                    <ExclamationTriangleIcon className="h-5 w-5 text-secondary shrink-0" />
                    <Typography className="text-text text-sm font-body break-words">
                        Key mismatch — the device may have regenerated its keys. Please re-pair.
                    </Typography>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                    <Button
                        onClick={retryVerify}
                        className="text-text normal-case font-header border border-ash p-2"
                    >
                        <ArrowPathIcon className="h-4 w-4 mr-1 inline" />
                        Retry verification
                    </Button>
                    <Button
                        onClick={() => onChangeOverlay("pair")}
                        className="bg-secondary text-text normal-case font-header p-2"
                    >
                        <LinkIcon className="h-4 w-4 mr-1 inline" />
                        Re-pair
                    </Button>
                </div>
            </div>
        );
    }

    if (status === ConnectionStatus.connected) {
        return (
            <div className="w-full bg-orange/20 border-b border-orange px-4 py-2 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                    <ExclamationTriangleIcon className="h-5 w-5 text-orange shrink-0" />
                    <Typography className="text-text text-sm font-body break-words">
                        This device doesn't recognize this browser. Pair the device to continue.
                    </Typography>
                </div>
                <Button
                    onClick={() => onChangeOverlay("pair")}
                    className="bg-orange text-text normal-case font-header p-2 shrink-0"
                >
                    <LinkIcon className="h-4 w-4 mr-1 inline" />
                    Pair Device
                </Button>
            </div>
        );
    }

    return null;
}

// One-shot toast for the first send failure of a connection (sends are
// write-without-response, so failures are otherwise invisible), or for why the
// device closed the connection; the connection notice wins when both are set
function SendErrorToast() {
    const { lastSendError, dismissSendError, connectionNotice, dismissConnectionNotice } = useBLEContext()!;
    const message = connectionNotice ?? lastSendError;
    const dismiss = connectionNotice ? dismissConnectionNotice : dismissSendError;

    useEffect(() => {
        if (!message) return;
        const timer = setTimeout(dismiss, 6000);
        return () => clearTimeout(timer);
    }, [message, dismiss]);

    if (!message) return null;

    return (
        <div
            className="fixed bottom-4 right-4 z-[10000] bg-ash border border-orange text-text text-sm font-body rounded-md px-4 py-3 shadow-lg cursor-pointer max-w-xs"
            onClick={dismiss}
            role="alert"
        >
            {message}
        </div>
    );
}

interface ConnectionButtonProps {
    showAuthOverlay: boolean;
    setShowAuthOverlay: Dispatch<SetStateAction<boolean>>;
    authState: AuthState | null;
}

// Status icon for a given device
function ConnectionButton({ showAuthOverlay, setShowAuthOverlay, authState }: ConnectionButtonProps) {
    const LONG_PRESS_DURATION = 2000;
    const { connectToDevice, status, device, sendEncrypted } = useBLEContext()!;
    const { start, end, cancel, longPressed } = useClickOrLongPress(LONG_PRESS_DURATION);
    const [progress, setProgress] = useState(0);
    const [isEditing, setIsEditing] = useState(false);
    const [isHovering, setIsHovering] = useState(false);
    const [wasLongPressed, setWasLongPressed] = useState(false);
    const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null); // track interval across renders
    const longPressTriggered = useRef(false);


    const [name, setName] = useState(device?.name || "Connect to Device");
    // Sync name when device changes
    useEffect(() => {
        setName(device?.name || "Connect to Device");
    }, [device]);

    const borderClass = statusBorderClass(status);


    // Once isEditing becmes false, if the device name was changed by the user, notify the device
    useEffect(() => {
        if (isEditing === false && wasLongPressed) {
            // This runs only when isEditing becomes false
            if(device?.name !== name){
                setName(name+'\0')

                var renamePacket = createRenamePacket(name);
                sendEncrypted(renamePacket) // 3 indicated a rename packet
                setWasLongPressed(false);
            }
        }
    }, [isEditing, device?.name, name, sendEncrypted]); // Trigger whenever these change

    // Wrapper for start that also increments progress
    const handleStart = (callback: () => void) => {
        if (!device) return;

        setProgress(0);
        longPressTriggered.current = false;
        const startTime = Date.now();

        intervalRef.current = setInterval(() => {
            const elapsed = Date.now() - startTime;
            const percentage = Math.min((elapsed / LONG_PRESS_DURATION) * 100, 100);
            setProgress(percentage);

            if (elapsed >= LONG_PRESS_DURATION) {
                clearInterval(intervalRef.current!);
                intervalRef.current = null;
                longPressTriggered.current = true;
                setWasLongPressed(true);
                callback(); // long press action
            }
        }, 16);
    };

    // On cancel or end
    const handleEnd = (clickFn?: () => void) => {
        if (intervalRef.current) {
            clearInterval(intervalRef.current);
            intervalRef.current = null;
        }
        setProgress(0);

        if (!longPressTriggered.current) {
            clickFn?.();
        }
    };

    // Wrapper to check auth before connecting
    const handleConnectClick = () => {
        // Don't proceed if auth state is still initializing
        if (authState === null) {
            return;
        }
        
        // Show auth overlay if authentication is required (not UNLOCKED)
        if (authState !== AuthState.UNLOCKED) {
            setShowAuthOverlay(true);
            return;
        }
        
        // If already UNLOCKED, proceed with connection
        connectToDevice();
    };

    return (
        <div className="flex justify-left w-full">
            <Button
                id="connection-button"
                title="Click to connect to a device, hold to rename it."
                className={`flex flex-col items-center justify-center w-full p-4 border-2 ${borderClass} bg-transparent hover:border-text min-h-10`}
                style={{
                    backgroundImage: `linear-gradient(to right, rgba(79, 172, 254, 0.2) 0%, rgba(79, 172, 254, 0.2) ${progress}%, transparent ${progress}%, transparent 100%)`,
                    backgroundRepeat: 'no-repeat',
                    transition: 'background-image 0.016s linear'
                }}
                onMouseDown={() => {if (device && status === ConnectionStatus.ready) handleStart(() => setIsEditing(true));}}
                onMouseLeave={() => {handleEnd(cancel); setIsHovering(false);}}
                onMouseUp={() => handleEnd(handleConnectClick)}
                onTouchStart={() => {if (device && status === ConnectionStatus.ready) handleStart(() => setIsEditing(true));}}
                onTouchCancel={() => {handleEnd(cancel);}}
                onTouchEnd={() => handleEnd(handleConnectClick)}
                onMouseEnter={() => {if (status === ConnectionStatus.ready) setIsHovering(true)}}
            >
                <div className="flex items-center justify-between w-full">
                    <div className="mr-10">
                        {/* If a device is connected get its name */}
                        <EditableDeviceName
                            isEditing={isEditing}
                            setIsEditing={setIsEditing}
                            name={name}
                            setName={setName}
                            isHovering={isHovering}
                        ></EditableDeviceName>
                    </div>
                    {/* Change the icon for connected and disconnected states */}
                    {status !== ConnectionStatus.disconnected && <SignalIcon className="h-5 w-5" />}
                    {status === ConnectionStatus.disconnected && <SignalSlashIcon className="h-5 w-5" />}
                </div>
            </Button>
        </div>
    );
}

interface NavbarProps {
    onChangeOverlay: (overlay: string | null) => void;
    onNavigate: (view: string) => void;
    activeView: string;
    activeOverlay: string | null;
}

export default function Navbar({ onChangeOverlay, onNavigate, activeView, activeOverlay }: NavbarProps) {
    const [isOpen, setIsOpen] = useState(false);
    const [showAuthOverlay, setShowAuthOverlay] = useState(false);
    const [authState, setAuthState] = useState<AuthState | null>(null);
    const { status, device, connectToDevice } = useBLEContext()!;

    // Subscribe to auth state
    useEffect(() => {
        const unsubscribe = authStateManager.subscribe((newState) => {
            console.log("[Navbar] Auth state changed to:", newState);
            setAuthState(newState);
            
            // Auto-hide auth overlay if it becomes unlocked (prevents flashing)
            if (newState === AuthState.UNLOCKED && showAuthOverlay) {
                setShowAuthOverlay(false);
            }
        });

        // Initialize auth state on mount - do NOT show overlay automatically
        authStateManager.initialize();

        return unsubscribe;
    }, [showAuthOverlay]);

    const borderClass = statusBorderClass(status);

    // Input views are only usable once the connection is verified (ready);
    // connected/unsupported/verifying/mismatch all mean "can't send yet"
    const inputsBlocked = status === ConnectionStatus.connected
        || status === ConnectionStatus.unsupported
        || status === ConnectionStatus.verifying
        || status === ConnectionStatus.mismatch;

    // Auto-close the pair overlay when pairing just succeeded or the device
    // dropped — but NOT when it was opened while already ready (Re-pair
    // entry), so only act on a status change, not on the status at open time
    const prevStatusRef = useRef(status);
    useEffect(() => {
        const prevStatus = prevStatusRef.current;
        prevStatusRef.current = status;

        if (activeOverlay !== "pair") return;

        const becameReady = prevStatus !== ConnectionStatus.ready && status === ConnectionStatus.ready;
        const becameDisconnected = prevStatus !== ConnectionStatus.disconnected && status === ConnectionStatus.disconnected;
        if (becameReady || becameDisconnected) {
            onChangeOverlay(null);
        }
    }, [activeOverlay, status, onChangeOverlay]);
    return (
        <>
        <div id="navbar" className="w-full bg-ink text-white">
            <ConnectionBanner onChangeOverlay={onChangeOverlay} />
            <div className="relative flex justify-between h-24 items-center px-4">
                {/* Left: Logo */}
                <div className="flex items-center space-x-3 cursor-pointer" onClick={() => setIsOpen(false)}>
                    <img src={ToothPaste} alt="ToothPaste" className="h-10 w-10" />
                    <Typography type="h3" className="hidden md:block select-none font-header font-bold text-text">
                        ToothPaste
                    </Typography>
                    <Typography type="h5" className="md:hidden select-none font-header font-bold text-text">
                        ToothPaste
                    </Typography>
                </div>

                {/* Center: Desktop menu */}
                <div className="hidden xl:flex absolute left-1/2 transform -translate-x-1/2 space-x-5 items-center">
                    <div className="flex items-center space-x-5">
                        <button
                            disabled={inputsBlocked}
                            className={`flex items-center space-x-1 p-2 gap-2 rounded disabled:text-ash disabled:hover:bg-transparent ${
                                activeView === "live" ? "disabled:border-ash border border-text" : "hover:bg-ash"
                            }`}
                            onClick={() => onNavigate("live")}
                        >
                            <PlayIcon className="h-5 w-5" />
                            <Typography className="font-header">Live Capture</Typography>
                        </button>

                        <button
                            disabled={inputsBlocked}
                            className={`flex items-center space-x-1 p-2 gap-2 rounded disabled:text-ash disabled:hover:bg-transparent ${
                                activeView === "paste" ? "disabled:border-ash border border-text" : "hover:bg-ash"
                            }`}
                            onClick={() => onNavigate("paste")}
                        >
                            <ClipboardIcon className="h-5 w-5" />
                            <Typography className="font-header">Paste</Typography>
                        </button>

                        <button
                            disabled={false}
                            className={`flex items-center space-x-1 p-2 gap-2 rounded disabled:text-ash disabled:hover:bg-transparent ${
                                activeView === "about" ? "disabled:border-ash border border-text" : "hover:bg-ash"
                            }`}
                            onClick={() => onNavigate("about")}
                        >
                            <QuestionMarkCircleIcon className="h-5 w-5" />
                            <Typography className="font-header">About</Typography>
                        </button>
                    </div>

                    {/* Vertical Separator */}
                    <div className="h-6 border-l border-text opacity-50"></div>

                    <div className="flex items-center space-x-5">
                        <button
                            disabled={inputsBlocked}
                            className={`flex items-center space-x-1 p-2 gap-2 rounded disabled:text-ash disabled:hover:bg-transparent ${
                                activeView === "update" ? "disabled:border-ash border border-text" : "hover:bg-ash"
                            }`}
                            onClick={() => onChangeOverlay("update")}
                        >
                            <CpuChipIcon className="h-5 w-5" />
                            <Typography className="font-header">Update</Typography>
                        </button>

                        <button
                            disabled={false}
                            className={`flex items-center space-x-1 p-2 gap-2 rounded hover:bg-ash`}
                            onClick={() => onChangeOverlay("quickstart")}
                            title="Show Quick Start Guide"
                        >
                            <PlayCircleIcon className="h-5 w-5" />
                            <Typography className="font-header">Quick Start</Typography>
                        </button>

                        {/* Device settings, once the connection is verified */}
                        {status === ConnectionStatus.ready && (
                            <button
                                className="flex items-center space-x-1 p-2 gap-2 rounded hover:bg-ash"
                                onClick={() => onChangeOverlay("settings")}
                            >
                                <Cog6ToothIcon className="h-5 w-5" />
                                <Typography className="font-header">Settings</Typography>
                            </button>
                        )}

                        {/* Visible whenever a device is connected, in any state —
                            the escape hatch when stored keys go stale (mismatch) */}
                        {device !== null && (
                            <button
                                className="flex items-center space-x-1 p-2 gap-2 rounded hover:bg-ash"
                                onClick={() => onChangeOverlay("pair")}
                            >
                                {status === ConnectionStatus.connected ? (
                                    <LinkIcon className="h-5 w-5" />
                                ) : (
                                    <ArrowPathIcon className="h-5 w-5" />
                                )}
                                <Typography className="font-header">
                                    {status === ConnectionStatus.connected ? "Pair Device" : "Re-pair Device"}
                                </Typography>
                            </button>
                        )}
                    </div>
                </div>

                {/* Right: Desktop ConnectionButton and Mobile Hamburger */}
                <div className="flex items-center space-x-3">
                    {/* Desktop */}
                    <div className="hidden xl:block">
                        <ConnectionButton 
                            showAuthOverlay={showAuthOverlay}
                            setShowAuthOverlay={setShowAuthOverlay}
                            authState={authState}
                        />
                    </div>

                    {/* Mobile Hamburger */}
                    <button
                        id="navbar-toggle"
                        onClick={() => setIsOpen(!isOpen)}
                        className={`xl:hidden flex items-center space-x-2 px-3 py-2 rounded hover:bg-ash border border-2 ${borderClass} focus:outline-none max-w-[200px] overflow-hidden`}
                        aria-label="Toggle menu"
                    >
                        <div className="flex flex-col min-w-0 flex-1 p-1">
                            {/* @ts-expect-error - "text" isn't in material-tailwind's Typography `color` union */}
                            <Typography variant="h6" color="text" className="text-md font-header font-medium normal-case truncate">
                                {device?.name || "Not Connected"}
                            </Typography>
                        </div>
                        {isOpen ? <XMarkIcon className="h-6 w-6" /> : <Bars3Icon className="h-6 w-6" />}
                    </button>
                </div>
            </div>

            {/* Mobile Dropdown Menu */}
            {isOpen && (
                <div className="xl:hidden flex flex-col space-y-2 px-4 pb-4">
                    <div className="flex flex-col space-y-2">
                        <button
                            disabled={inputsBlocked}
                            className={`flex font-header items-center space-x-1 px-3 py-2 gap-1 rounded disabled:text-ash disabled:hover:bg-transparent ${
                                activeView === "live" ? "bg-ash" : "hover:bg-ash"
                            }`}
                            onClick={() => {
                                onNavigate("live");
                                setIsOpen(false);
                            }}
                        >
                            <PlayIcon className="h-5 w-5" />
                            <span>Live Capture</span>
                        </button>

                        <button
                            disabled={inputsBlocked}
                            className={`flex font-header items-center space-x-1 px-3 py-2 gap-1 rounded hover:bg-ash disabled:text-ash disabled:hover:bg-transparent ${
                                activeView === "paste" ? "bg-ash" : "hover:bg-ash"
                            }`}
                            onClick={() => {
                                onNavigate("paste");
                                setIsOpen(false);
                            }}
                        >
                            <ClipboardIcon className="h-5 w-5" />
                            <span>Paste</span>
                        </button>

                        <button
                            disabled={false}
                            className={`flex font-header items-center space-x-1 px-3 py-2 gap-1 rounded disabled:text-ash disabled:hover:bg-transparent ${
                                activeView === "about" ? "bg-ash" : "hover:bg-ash"
                            }`}
                            onClick={() => {
                                onNavigate("about");
                                setIsOpen(false);
                            }}
                        >
                            <QuestionMarkCircleIcon className="h-5 w-5" />
                            <span>About</span>
                        </button>
                    </div>

                    {/* Horizontal Separator */}
                    <div className="h-px bg-text opacity-50 my-2"></div>

                    <div className="flex flex-col space-y-2">
                        <button
                            disabled={inputsBlocked}
                            className={`flex font-header items-center space-x-1 px-3 py-2 gap-1 rounded disabled:text-ash disabled:hover:bg-transparent ${
                                activeView === "update" ? "bg-ash" : "hover:bg-ash"
                            }`}
                            onClick={() => {
                                onChangeOverlay("update");
                                setIsOpen(false);
                            }}
                        >
                            <CpuChipIcon className="h-5 w-5" />
                            <span>Update</span>
                        </button>

                        <button
                            disabled={false}
                            className={`flex font-header items-center space-x-1 px-3 py-2 gap-1 rounded hover:bg-ash`}
                            onClick={() => {
                                onChangeOverlay("quickstart");
                                setIsOpen(false);
                            }}
                        >
                            <PlayCircleIcon className="h-5 w-5" />
                            <span>Quick Start</span>
                        </button>

                        {status === ConnectionStatus.ready && (
                            <button
                                className="flex font-header items-center space-x-1 px-3 py-2 gap-1 rounded hover:bg-ash"
                                onClick={() => {
                                    onChangeOverlay("settings");
                                    setIsOpen(false);
                                }}
                            >
                                <Cog6ToothIcon className="h-5 w-5" />
                                <span>Settings</span>
                            </button>
                        )}

                        {device !== null && (
                            <button
                                className="flex font-header items-center space-x-1 px-3 py-2 rounded hover:bg-ash"
                                onClick={() => {
                                    onChangeOverlay("pair");
                                    setIsOpen(false);
                                }}
                            >
                                {status === ConnectionStatus.connected ? (
                                    <LinkIcon className="h-5 w-5" />
                                ) : (
                                    <ArrowPathIcon className="h-5 w-5" />
                                )}
                                <span>{status === ConnectionStatus.connected ? "Pair Device" : "Re-pair Device"}</span>
                            </button>
                        )}
                    </div>

                    <ConnectionButton 
                        showAuthOverlay={showAuthOverlay}
                        setShowAuthOverlay={setShowAuthOverlay}
                        authState={authState}
                    />
                </div>
            )}
        </div>

        {showAuthOverlay && (
            <AuthenticationOverlay
                onAuthSuccess={() => {
                    setShowAuthOverlay(false);
                    connectToDevice();
                }}
                onClose={() => setShowAuthOverlay(false)}
            />
        )}

        <SendErrorToast />
        </>
    );
}
