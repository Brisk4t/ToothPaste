import { useEffect, useRef } from "react";
import type { ComponentProps, ReactNode } from "react";
import { Typography } from "@material-tailwind/react";
import { ChevronDownIcon, VideoCameraIcon } from "@heroicons/react/24/outline";
import { IconToggleButton } from "../shared/buttons";
import { ConnectionStatus } from "../../context/BLEContext";
import type { VideoInput } from "../../services/useVideoInput";

const formatResolution = (resolution: string) => resolution.replace("x", " × ");

// The device's picture, fitted inside the capture area without changing its size.
// Takes no input: every event goes to the capture input above it.
export function VideoBackground({ video }: { video: VideoInput }) {
    const { stream, setReceiving } = video;
    const videoRef = useRef<HTMLVideoElement | null>(null);

    useEffect(() => {
        if (videoRef.current) videoRef.current.srcObject = stream;
    }, [stream]);

    if (!stream) return null;

    // Runs on start and whenever the device changes its output size
    const updateSize = () => {
        const element = videoRef.current;
        if (element?.videoWidth) setReceiving({ width: element.videoWidth, height: element.videoHeight });
    };

    return (
        <video
            id="video-input"
            ref={videoRef}
            autoPlay
            muted
            playsInline
            onLoadedMetadata={updateSize}
            onResize={updateSize}
            className="absolute inset-0 h-full w-full rounded-xl object-contain pointer-events-none z-0"
        />
    );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
    return (
        <label className="flex flex-col gap-1">
            <span className="text-dust text-xs font-header">{label}</span>
            {children}
        </label>
    );
}

// Dropdown with its own arrow: the browser's sits right against the edge
function Select(props: ComponentProps<"select">) {
    return (
        <div className="relative">
            <select
                {...props}
                className="w-full appearance-none truncate bg-background text-text border border-ash rounded-md pl-3 pr-9 py-1.5 font-body text-sm focus:outline-none focus:border-primary"
            />
            <ChevronDownIcon className="absolute right-3 top-1/2 -translate-y-1/2 h-4 w-4 text-dust pointer-events-none" />
        </div>
    );
}

// Button that opens the video device, resolution and cursor choices
// onClose runs when the button closes the menu, to hand focus back
export function VideoInputMenu({ video, onClose }: { video: VideoInput; onClose: () => void }) {
    const { devices, deviceId, receiving, resolution, error, hideCursor, menuOpen: isOpen, setMenuOpen: setIsOpen } = video;
    const menuRef = useRef<HTMLDivElement | null>(null);

    // Close when clicking anywhere else, such as back into the capture area
    useEffect(() => {
        if (!isOpen) return;
        const onPointerDown = (e: PointerEvent) => {
            if (!menuRef.current?.contains(e.target as Node)) setIsOpen(false);
        };
        document.addEventListener("pointerdown", onPointerDown);
        return () => document.removeEventListener("pointerdown", onPointerDown);
    }, [isOpen]);

    const received = receiving && `${receiving.width}x${receiving.height}`;
    const isKnown = devices.some((d) => d.deviceId === deviceId);

    return (
        <div ref={menuRef} className="relative">
            <IconToggleButton
                title="Video Input"
                toggled={isOpen || deviceId !== null}
                onClick={() => { setIsOpen(!isOpen); if (isOpen) onClose(); }}
                Icon={VideoCameraIcon}
                hoverText="Video Input"
                connectionStatus={ConnectionStatus.ready} // Sends nothing, so it works without a device
            />
            {isOpen && (
                <div id="video-input-menu" className="absolute bottom-0 right-12 w-64 rounded-xl border-2 border-ash bg-ink p-4 flex flex-col gap-3">
                    <Typography type="h6" className="font-header text-text">Video Input</Typography>

                    {!video.supported && (
                        <span className="text-dust text-sm font-body">This browser can't use video devices here. The page must be opened over HTTPS.</span>
                    )}

                    {video.needsAccess && (
                        <button onClick={() => { void video.requestAccess(); }} className="h-10 rounded-lg bg-primary text-white font-header text-sm font-medium">
                            Allow video access
                        </button>
                    )}

                    {video.supported && !video.needsAccess && (<>
                        <Field label="Device">
                            <Select
                                id="video-input-device"
                                value={deviceId ?? ""}
                                onChange={(e) => video.selectDevice(e.target.value || null)}
                            >
                                <option value="">{devices.length > 0 ? "Off" : "No video devices found"}</option>
                                {deviceId && !isKnown && <option value={deviceId}>Disconnected device</option>}
                                {devices.map((d) => <option key={d.deviceId} value={d.deviceId}>{d.label}</option>)}
                            </Select>
                        </Field>
                        <Field label="Input resolution">
                            <Select
                                id="video-input-resolution"
                                value={resolution}
                                onChange={(e) => video.selectResolution(e.target.value)}
                            >
                                {video.resolutions.map((r) => <option key={r} value={r}>{formatResolution(r)}</option>)}
                            </Select>
                        </Field>
                    </>)}

                    {/* Devices without the chosen mode send the closest one they have */}
                    {received && (
                        <span className={`text-xs font-body ${received === resolution ? "text-dust" : "text-orange"}`}>
                            Receiving {formatResolution(received)}{received !== resolution && ", the closest this device has"}
                        </span>
                    )}
                    {error && <span className="text-orange text-sm font-body" role="alert">{error}</span>}

                    {/* Works with or without video */}
                    <div className="flex items-center justify-between gap-3 border-t border-ash pt-3">
                        <span className="text-text text-sm font-body">Hide cursor while capturing</span>
                        <button
                            id="hide-cursor-switch"
                            role="switch"
                            aria-checked={hideCursor}
                            aria-label="Hide cursor while capturing"
                            onClick={() => video.setHideCursor(!hideCursor)}
                            className={`relative h-6 w-11 shrink-0 rounded-full transition-colors ${hideCursor ? "bg-primary" : "bg-ash"}`}
                        >
                            <span className={`absolute top-0.5 h-5 w-5 rounded-full bg-text transition-all ${hideCursor ? "left-[1.375rem]" : "left-0.5"}`} />
                        </button>
                    </div>
                </div>
            )}
        </div>
    );
}
