import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { fromBinary } from "@bufbuild/protobuf";
import { BLEContext, ConnectionStatus } from "./BLEContext";
import { ECDHContext } from "./ECDHContext";
import { createSettingsGetPacket, createSettingsSetPacket, isVersionCompatible } from "../services/packetService/packetFunctions";
import * as ToothPacketPB from "../services/packetService/toothpacket/toothpacket_pb.js";
import type { SettingDescriptor, SettingsResponse } from "../services/packetService/toothpacket/toothpacket_pb.js";

// Ids of the settings the web app applies itself (the rest are only shown)
export const SETTING_IDS = {
    MOUSE_SENSITIVITY: 4,
} as const;

// How long to wait for each settings reply
const RESPONSE_TIMEOUT_MS = 3000;

// First firmware with settings
const SETTINGS_MIN_FIRMWARE = "0.11.0";

export interface DeviceSetting {
    descriptor: SettingDescriptor;
    value: number;
}

export type SettingsLoadState = "idle" | "loading" | "ready" | "unsupported" | "error";

export interface SettingsContextValue {
    settings: DeviceSetting[];
    loadState: SettingsLoadState;
    error: string | null;
    reload: () => Promise<void>;
    setValue: (id: number, value: number) => Promise<void>;
    getValue: (id: number) => number | undefined;
}

export const SettingsContext = createContext<SettingsContextValue | null>(null);
export const useSettings = () => useContext(SettingsContext)!;

// Readable message for a refused request
function describeStatus(status: ToothPacketPB.SettingsResponse_Status): string {
    switch (status) {
        case ToothPacketPB.SettingsResponse_Status.UNKNOWN_SETTING: return "The device doesn't have this setting.";
        case ToothPacketPB.SettingsResponse_Status.INVALID_VALUE: return "The device rejected that value.";
        case ToothPacketPB.SettingsResponse_Status.STORAGE_ERROR: return "The device couldn't save the setting.";
        case ToothPacketPB.SettingsResponse_Status.BAD_REQUEST: return "The device didn't understand the request.";
        default: return "The device refused the change.";
    }
}

// Device settings, loaded from the device once the connection is verified
export function SettingsProvider({ children }: { children: ReactNode }) {
    const { status, firmwareVersion, sendEncrypted, waitForResponse, refreshPairingMode } = useContext(BLEContext)!;
    const { decryptPayload } = useContext(ECDHContext)!;
    const [settings, setSettings] = useState<DeviceSetting[]>([]);
    const [loadState, setLoadState] = useState<SettingsLoadState>("idle");
    const [error, setError] = useState<string | null>(null);

    // One request at a time: replies carry no request id, so they match by order
    const queueRef = useRef<Promise<unknown>>(Promise.resolve());
    const connectionRef = useRef(0); // bumped on every (dis)connect so stale loads drop their results

    // Send one settings request and decrypt its reply
    const request = useCallback((payload: ReturnType<typeof createSettingsGetPacket>): Promise<SettingsResponse> => {
        const run = async () => {
            const reply = waitForResponse([ToothPacketPB.ResponsePacket_ResponseType.SETTINGS], RESPONSE_TIMEOUT_MS);
            await sendEncrypted(payload);
            const packet = await reply;
            const plaintext = await decryptPayload(packet.encryptedPayload);
            return fromBinary(ToothPacketPB.SettingsResponseSchema, plaintext);
        };
        const result = queueRef.current.then(run, run);
        queueRef.current = result.catch(() => undefined);
        return result;
    }, [sendEncrypted, waitForResponse, decryptPayload]);

    // Fetch every setting's descriptor and value, one by one
    const reload = useCallback(async () => {
        const connection = connectionRef.current;
        if (firmwareVersion && !isVersionCompatible(firmwareVersion, [SETTINGS_MIN_FIRMWARE + "^"])) {
            setLoadState("unsupported");
            return;
        }
        setLoadState("loading");
        setError(null);
        try {
            const loaded: DeviceSetting[] = [];
            let total = 1;
            for (let i = 0; i < total; i++) {
                const response = await request(createSettingsGetPacket(i));
                total = response.total;
                if (response.descriptor && response.current) {
                    loaded.push({ descriptor: response.descriptor, value: response.current.value });
                }
            }
            if (connection !== connectionRef.current) return;
            setSettings(loaded);
            setLoadState("ready");
        } catch (e) {
            if (connection !== connectionRef.current) return;
            const timedOut = e instanceof Error && e.message.startsWith("Timed out");
            setLoadState(timedOut ? "unsupported" : "error");
            setError(timedOut ? null : (e instanceof Error ? e.message : String(e)));
        }
    }, [request, firmwareVersion]);

    // Change one setting; resolves once the device has saved it, throws if refused
    const setValue = useCallback(async (id: number, value: number) => {
        const response = await request(createSettingsSetPacket(id, value));
        const current = response.current;
        if (current) {
            setSettings((prev) => prev.map((s) => (s.descriptor.id === current.id ? { ...s, value: current.value } : s)));
        }
        if (response.status !== ToothPacketPB.SettingsResponse_Status.OK) {
            throw new Error(describeStatus(response.status));
        }
        // Some settings change what the device advertises (e.g. its pairing mode)
        await refreshPairingMode();
    }, [request, refreshPairingMode]);

    const getValue = useCallback((id: number) => settings.find((s) => s.descriptor.id === id)?.value, [settings]);

    // Load once the connection is verified; forget everything when it ends
    useEffect(() => {
        connectionRef.current++;
        if (status === ConnectionStatus.ready) {
            void reload();
        }
        else {
            setSettings([]);
            setLoadState("idle");
            setError(null);
        }
    }, [status]);

    const value = useMemo(
        () => ({ settings, loadState, error, reload, setValue, getValue }),
        [settings, loadState, error, reload, setValue, getValue]
    );

    return <SettingsContext.Provider value={value}>{children}</SettingsContext.Provider>;
}
