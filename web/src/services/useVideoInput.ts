import { useCallback, useEffect, useRef, useState } from 'react';

// Resolutions offered for the video device, largest first
export const VIDEO_RESOLUTIONS = [
    "3840x2160", "2560x1440", "1920x1200", "1920x1080", "1600x900", "1280x1024",
    "1280x720", "1024x768", "800x600", "640x480",
];
const DEFAULT_RESOLUTION = "1920x1080";
const PREFERRED_FRAME_RATE = 60;

// The resolution is remembered for good. The device only for this tab, so a page reload picks the
// video back up but a new visit never turns a camera on by itself.
const RESOLUTION_KEY = 'video_input_resolution';
const DEVICE_KEY = 'video_input_device';
const HIDE_CURSOR_KEY = 'video_input_hide_cursor';

interface Size {
    width: number;
    height: number;
}

export interface VideoInput {
    supported: boolean;
    devices: MediaDeviceInfo[]; // Empty until access is allowed
    needsAccess: boolean; // The browser hides device names until the user allows access
    deviceId: string | null; // Chosen device, null when off
    resolution: string;
    resolutions: string[]; // Those the running device can reach
    stream: MediaStream | null;
    receiving: Size | null; // What the device really sends
    error: string | null;
    menuOpen: boolean;
    hideCursor: boolean; // Hide this computer's cursor while the mouse is captured
    requestAccess: () => Promise<void>;
    selectDevice: (deviceId: string | null) => void;
    selectResolution: (resolution: string) => void;
    setReceiving: (size: Size) => void;
    setHideCursor: (hide: boolean) => void;
    setMenuOpen: (open: boolean) => void;
}

export const parseResolution = (resolution: string): Size => {
    const [width, height] = resolution.split("x").map(Number);
    return { width, height };
};

// Readable reason for a failed getUserMedia call
function describeError(e: unknown): string {
    switch (e instanceof Error ? e.name : "") {
        case "NotAllowedError": return "Video access is blocked. Allow the camera for this site in your browser.";
        case "NotFoundError":
        case "OverconstrainedError": return "The video device isn't connected.";
        case "NotReadableError":
        case "AbortError": return "The video device couldn't be started. Another app may be using it.";
        default: return e instanceof Error ? e.message : String(e);
    }
}

function storedResolution() {
    const stored = localStorage.getItem(RESOLUTION_KEY);
    return stored && VIDEO_RESOLUTIONS.includes(stored) ? stored : DEFAULT_RESOLUTION;
}

// The device chosen earlier in this tab, if any
function storedDevice(): { id: string; label: string } | null {
    try {
        return JSON.parse(sessionStorage.getItem(DEVICE_KEY) ?? "null");
    } catch {
        return null;
    }
}

const stopStream = (stream: MediaStream) => stream.getTracks().forEach((track) => track.stop());

// Live picture from a video capture device. Stops the device when disabled or unmounted.
export function useVideoInput(enabled: boolean): VideoInput {
    const supported = !!navigator.mediaDevices?.getUserMedia; // Missing on insecure (http) pages
    const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
    const [needsAccess, setNeedsAccess] = useState(false);
    const [deviceId, setDeviceId] = useState(() => storedDevice()?.id ?? null);
    const isRestoredRef = useRef(true); // The device id is from before a reload and hasn't worked yet
    const [resolution, setResolution] = useState(storedResolution);
    const [stream, setStream] = useState<MediaStream | null>(null);
    const [maxSize, setMaxSize] = useState<Size | null>(null);
    const [receiving, setReceiving] = useState<Size | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [hideCursor, setHideCursorState] = useState(() => localStorage.getItem(HIDE_CURSOR_KEY) !== "false"); // On by default
    const [menuOpen, setMenuOpen] = useState(false);
    const [attempt, setAttempt] = useState(0); // Bumped to try the same device again

    const refreshDevices = useCallback(async () => {
        const found = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === "videoinput");
        const named = found.filter((d) => d.deviceId && d.label);
        setDevices(named);
        setNeedsAccess(found.length > 0 && named.length === 0);
        return named;
    }, []);

    // Trigger the browser's permission prompt; the stream itself isn't needed
    const requestAccess = async () => {
        setError(null);
        try {
            stopStream(await navigator.mediaDevices.getUserMedia({ video: true }));
            await refreshDevices();
        } catch (e) {
            setError(describeError(e));
        }
    };

    // Keep the list current, and pick the chosen device back up when it's plugged in again
    useEffect(() => {
        if (!supported || !enabled) return;
        const onDeviceChange = async () => {
            const found = await refreshDevices();
            if (error && found.some((d) => d.deviceId === deviceId)) setAttempt((n) => n + 1);
        };
        void refreshDevices();
        navigator.mediaDevices.addEventListener("devicechange", onDeviceChange);
        return () => navigator.mediaDevices.removeEventListener("devicechange", onDeviceChange);
    }, [supported, enabled, refreshDevices, deviceId, error]);

    // Browsers may give devices new ids on every visit. Find the restored one by name instead,
    // unless the name is ambiguous.
    useEffect(() => {
        const stored = storedDevice();
        if (!isRestoredRef.current || !stored || devices.some((d) => d.deviceId === deviceId)) return;
        const matches = devices.filter((d) => d.label === stored.label);
        if (matches.length === 1) setDeviceId(matches[0].deviceId);
    }, [devices, deviceId]);

    // Run the chosen device. Changing the resolution reopens it, since a capture device can
    // only be in one mode at a time.
    useEffect(() => {
        if (!supported || !enabled || !deviceId) return;
        let cancelled = false;
        let opened: MediaStream | null = null;
        const { width, height } = parseResolution(resolution);

        const start = async () => {
            setError(null);
            try {
                const constraints: MediaTrackConstraints & { resizeMode: string } = {
                    deviceId: { exact: deviceId }, // Never fall back to another camera
                    width: { ideal: width },
                    height: { ideal: height },
                    frameRate: { ideal: PREFERRED_FRAME_RATE },
                    resizeMode: "none", // Use the device's own modes, not a picture rescaled by the browser
                };
                const media = await navigator.mediaDevices.getUserMedia({ video: constraints });
                if (cancelled) {
                    stopStream(media);
                    return;
                }
                opened = media;
                isRestoredRef.current = false;
                const track = media.getVideoTracks()[0];
                const capabilities = track.getCapabilities?.(); // Not in every browser
                setMaxSize(capabilities?.width?.max && capabilities.height?.max
                    ? { width: capabilities.width.max, height: capabilities.height.max }
                    : null);
                // Fires when the device is unplugged, not when we stop it
                track.addEventListener("ended", () => {
                    setStream(null);
                    setError("The video device was disconnected.");
                });
                setStream(media);
                void refreshDevices(); // Names are available from here on
            } catch (e) {
                if (!cancelled) setError(describeError(e));
            }
        };
        void start();

        return () => {
            cancelled = true;
            if (opened) stopStream(opened);
            setStream(null);
            setReceiving(null);
        };
    }, [supported, enabled, deviceId, resolution, attempt, refreshDevices]);

    const selectDevice = (id: string | null) => {
        const label = devices.find((d) => d.deviceId === id)?.label ?? "";
        if (id) sessionStorage.setItem(DEVICE_KEY, JSON.stringify({ id, label }));
        else sessionStorage.removeItem(DEVICE_KEY);
        isRestoredRef.current = false;
        setError(null);
        setMaxSize(null);
        setDeviceId(id);
    };

    const selectResolution = (value: string) => {
        localStorage.setItem(RESOLUTION_KEY, value);
        setResolution(value);
    };

    const setHideCursor = (hide: boolean) => {
        localStorage.setItem(HIDE_CURSOR_KEY, String(hide));
        setHideCursorState(hide);
    };

    // Leave out what the device can't reach, but always keep the current choice
    const resolutions = VIDEO_RESOLUTIONS.filter((option) => {
        const { width, height } = parseResolution(option);
        return option === resolution || !maxSize || (width <= maxSize.width && height <= maxSize.height);
    });

    return {
        supported, devices, needsAccess, deviceId, resolution, resolutions, stream, receiving, error, hideCursor, menuOpen,
        requestAccess, selectDevice, selectResolution, setReceiving, setHideCursor, setMenuOpen,
    };
}
