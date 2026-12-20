import {
    createContext,
    useContext,
    useState,
    useRef,
    useMemo,
    useCallback,
} from "react";
import type { RefObject, ReactNode } from "react";
import { keyExists, loadBase64 } from "../services/localSecurity/EncryptedStorage";
import { ECDHContext } from "./ECDHContext";
import { createUnencryptedPacket, createCodePairPacket, unpackResponsePacket, createVerifyPacket, supportsVerify, isVersionCompatible } from "../services/packetService/packetFunctions";
import { PacketQueue } from "../services/packetService/PacketQueue";
import { toBinary, fromBinary } from "@bufbuild/protobuf";
import { getErrorMessage } from "../lib/utils";

import * as ToothPacketPB from '../services/packetService/toothpacket/toothpacket_pb.js';
import type { DataPacket, DataPacket_PacketID, EncryptedData, ResponsePacket, ResponsePacket_ResponseType } from '../services/packetService/toothpacket/toothpacket_pb.js';

type ClipboardDevice = BluetoothDevice & { macAddress?: string };

export const ConnectionStatus = {
    disconnected: 0,
    ready: 1,
    connected: 2,
    unsupported: 3,
    verifying: 4, // keys derived, VERIFY sent, waiting for PONG
    mismatch: 5,  // DECRYPT_FAILED received or verification timed out
} as const;
export type ConnectionStatus = typeof ConnectionStatus[keyof typeof ConnectionStatus];

// How long to wait for a PONG after sending a VERIFY packet before
// declaring a key mismatch
const VERIFY_TIMEOUT_MS = 3000;

interface ReadySignal {
    promise: Promise<void> | null;
    resolve: (() => void) | null;
}

// Someone waiting for the next response packet of certain types (see waitForResponse)
interface ResponseWaiter {
    types: ResponsePacket_ResponseType[];
    resolve: (packet: ResponsePacket) => void;
    reject: (error: Error) => void;
    timer: ReturnType<typeof setTimeout>;
}

export interface BLEContextValue {
    device: ClipboardDevice | null;
    server: BluetoothRemoteGATTServer | null;
    pktCharacteristic: BluetoothRemoteGATTCharacteristic | null;
    status: ConnectionStatus;
    connectToDevice: () => Promise<void>;
    readyToReceive: RefObject<ReadySignal>;
    sendEncrypted: (inputPayload: unknown, prefix?: number) => Promise<void>;
    sendUnencrypted: (inputString: string) => Promise<void>;
    pairingMode: ToothPacketPB.DeviceInfo_PairingMode;
    firmwareVersion: string | null; // known once connected, before pairing
    refreshPairingMode: () => Promise<void>;
    sendCodePair: (packetID: DataPacket_PacketID, payload: Uint8Array<ArrayBuffer>) => Promise<void>;
    waitForResponse: (types: ResponsePacket_ResponseType[], timeoutMs: number) => Promise<ResponsePacket>;
    retryVerify: () => void;
    lastSendError: string | null;
    dismissSendError: () => void;
    connectionNotice: string | null; // why the device closed the connection (takeover)
    dismissConnectionNotice: () => void;
}

export const BLEContext = createContext<BLEContextValue | null>(null);
export const useBLEContext = () => useContext(BLEContext);
export const supportedFirmwareVersions = ["0.9.0^"]; // Supported firmware versions for compatibility checks

export function BLEProvider({ children }: { children: ReactNode }) {

    // Constants
    const serviceUUID = "19b10000-e8f2-537e-4f6c-d104768a1214"; // ClipBoard service UUID from example

    const packetCharacteristicUUID = "6856e119-2c7b-455a-bf42-cf7ddd2c5907"; // String pktCharacteristic UUID
    const hidSemaphorepktCharacteristicUUID = "6856e119-2c7b-455a-bf42-cf7ddd2c5908"; // String pktCharacteristic UUID
    const macAddressCharacteristicUUID = "19b10002-e8f2-537e-4f6c-d104768a1214"
    const deviceInfoCharacteristicUUID = "19b10003-e8f2-537e-4f6c-d104768a1214" // firmware >= 0.11.0

    // BLE Connection Variables
    const [status, setStatus] = useState<ConnectionStatus>(ConnectionStatus.disconnected); // 0 = disconnected, 1 = connected & paired, 2 = connected & not paired
    const [device, setDevice] = useState<ClipboardDevice | null>(null);
    const [server, setServer] = useState<BluetoothRemoteGATTServer | null>(null);
    const [pktCharacteristic, setpktCharacteristic] = useState<BluetoothRemoteGATTCharacteristic | null>(null);
    // Pairing mode the device reports after connecting; decides which pairing screen to show
    const [pairingMode, setPairingMode] = useState<ToothPacketPB.DeviceInfo_PairingMode>(ToothPacketPB.DeviceInfo_PairingMode.SECURE);
    const deviceInfoCharRef = useRef<BluetoothRemoteGATTCharacteristic | null>(null);
    // Firmware version: from DeviceInfo, or the first response packet on firmware without it
    const [firmwareVersion, setFirmwareVersion] = useState<string | null>(null);
    const firmwareVersionRef = useRef<string | null>(null);
    const versionSupportedRef = useRef(true);
    const pktCharRef = useRef<BluetoothRemoteGATTCharacteristic | null>(null);

    // VERIFY/PONG state: nonce of the in-flight VERIFY packet and its timeout timer
    const verifyNonceRef = useRef<Uint8Array | null>(null);
    const verifyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    // Send-failure toast is shown at most once per connection
    const sendErrorShownRef = useRef(false);
    const [lastSendError, setLastSendError] = useState<string | null>(null);
    const [connectionNotice, setConnectionNotice] = useState<string | null>(null);


    const { loadKeys, createEncryptedPackets } = useContext(ECDHContext)!;
    const readyToReceive = useRef<ReadySignal>({ promise: null, resolve: null });

    const sendChainRef = useRef<Promise<void>>(Promise.resolve());

    // Pending waitForResponse() calls, resolved from the response notification handler
    const responseWaitersRef = useRef<ResponseWaiter[]>([]);

    // Resolve with the next response packet of one of these types; rejects on
    // timeout or disconnect. Call before sending the request so the reply can't be missed.
    const waitForResponse = (types: ResponsePacket_ResponseType[], timeoutMs: number): Promise<ResponsePacket> =>
        new Promise<ResponsePacket>((resolve, reject) => {
            const waiter: ResponseWaiter = {
                types,
                resolve,
                reject,
                timer: setTimeout(() => {
                    responseWaitersRef.current = responseWaitersRef.current.filter((w) => w !== waiter);
                    reject(new Error("Timed out waiting for the device"));
                }, timeoutMs),
            };
            responseWaitersRef.current.push(waiter);
        });

    // Hand a response packet to every waiter expecting its type
    const dispatchToWaiters = (packet: ResponsePacket) => {
        const matching = responseWaitersRef.current.filter((w) => w.types.includes(packet.responseType));
        if (matching.length === 0) return;
        responseWaitersRef.current = responseWaitersRef.current.filter((w) => !matching.includes(w));
        for (const w of matching) {
            clearTimeout(w.timer);
            w.resolve(packet);
        }
    };

    // Fail every pending waiter (the connection went away)
    const rejectAllWaiters = (reason: string) => {
        const waiters = responseWaitersRef.current;
        responseWaitersRef.current = [];
        for (const w of waiters) {
            clearTimeout(w.timer);
            w.reject(new Error(reason));
        }
    };

    // Run a send task after every previously queued send has settled
    const enqueueSend = (task: () => Promise<void>): Promise<void> => {
        const next = sendChainRef.current.then(task, task);
        sendChainRef.current = next.catch(() => {});
        return next;
    };

    // Send a text string as a byte array without encryption
    const sendUnencrypted = (inputString: string): Promise<void> => enqueueSend(async () => {
        try {
            const packetData = createUnencryptedPacket(inputString);
            await pktCharRef.current!.writeValueWithoutResponse(packetData);
        } catch (error) {
            console.error("Error sending AUTH packet", error);
        }
    });

    // Send an unencrypted code-pairing packet (see services/pairing/codePairing.ts)
    const sendCodePair = (packetID: DataPacket_PacketID, payload: Uint8Array<ArrayBuffer>): Promise<void> => enqueueSend(async () => {
        const pktChar = pktCharRef.current;
        if (!pktChar) throw new Error("Not connected");
        await pktChar.writeValueWithoutResponse(createCodePairPacket(packetID, payload));
    });

    // Encrypt and send untyped data stream (string, array, etc.) with a random IV and GCM tag added, chunk data if too large
    // inputPayload can be a single payload or an array of payloads
    // Uses a FIFO queue where encryption produces packets and sending consumes them concurrently
    // (encoding into protobuf must be done by the calling function)
    // Sends are serialized through enqueueSend so packets from different callers
    // (mouse, keyboard, VERIFY) never interleave or overlap on the characteristic
    const sendEncrypted = (inputPayload: unknown, prefix = 0): Promise<void> =>
        enqueueSend(() => sendEncryptedNow(inputPayload, prefix));

    // Encrypt and write the payload immediately (callers go through sendEncrypted)
    const sendEncryptedNow = async (inputPayload: unknown, prefix = 0): Promise<void> => {
        // Read the characteristic through the ref: this function may be invoked
        // from notification listeners that close over an older render, where the
        // pktCharacteristic state is still null
        const pktChar = pktCharRef.current;
        if (!pktChar) return;

        // Create a packet queue to hold encrypted packets before sending
        const packetQueue = new PacketQueue<DataPacket>();

        try {
            // Determine if input is an array or single payload
            const payloads = Array.isArray(inputPayload) ? inputPayload : [inputPayload];

            // Producer: Encrypt payloads and enqueue them
            const producerTask = (async () => {
                try {
                    for (const payload of payloads) {
                        // inputPayload is intentionally untyped at this boundary (string, Uint8Array,
                        // or protobuf EncryptedData depending on caller); the actual encoding into
                        // EncryptedData is the calling function's responsibility, per the comment above.
                        for await (const packet of createEncryptedPackets(0, payload as EncryptedData, true, prefix)) {
                            packetQueue.enqueue(packet);
                        }
                    }
                } finally {
                    packetQueue.finish();
                }
            })();

            // Consumer: Dequeue and send packets
            const consumerTask = (async () => {
                while (true) {
                    const packet = await packetQueue.dequeue();
                    if (packet === null) break;

                    // Each packet is a ToothPaste DataPacket object with encryptedData component
                    await pktChar.writeValueWithoutResponse(
                        toBinary(ToothPacketPB.DataPacketSchema, packet)
                    );
                }
            })();

            // Wait for both producer and consumer to complete
            await Promise.all([producerTask, consumerTask]);

        } catch (error) {
            console.error("Error sending encrypted packet", error);
            // Surface the first failure per connection — sends are otherwise silent
            if (!sendErrorShownRef.current) {
                sendErrorShownRef.current = true;
                setLastSendError(`Send failed: ${getErrorMessage(error)}`);
            }
        }
    };

    // Cancel any in-flight VERIFY exchange (timer + stored nonce)
    const clearVerifyTimer = () => {
        if (verifyTimerRef.current) {
            clearTimeout(verifyTimerRef.current);
            verifyTimerRef.current = null;
        }
        verifyNonceRef.current = null;
    };

    // Send an encrypted VERIFY packet with a fresh nonce and arm the timeout
    const sendVerifyPacket = () => {
        clearVerifyTimer();
        const nonce = crypto.getRandomValues(new Uint8Array(16));
        verifyNonceRef.current = nonce;
        setStatus(ConnectionStatus.verifying);
        void sendEncrypted(createVerifyPacket(nonce));
        verifyTimerRef.current = setTimeout(() => {
            verifyNonceRef.current = null;
            setStatus(ConnectionStatus.mismatch);
        }, VERIFY_TIMEOUT_MS);
    };

    // Load the stored keys, then start the VERIFY/PONG exchange that proves
    // both sides derived the same session key
    const startVerification = async (deviceObj: ClipboardDevice, salt?: Uint8Array<ArrayBuffer>): Promise<void> => {
        clearVerifyTimer();
        try {
            await loadKeys(deviceObj.macAddress!, salt);
        } catch (error) {
            console.error("Failed to load keys for verification", error);
            setStatus(ConnectionStatus.mismatch);
            return;
        }
        sendVerifyPacket();
    };

    // Re-run the VERIFY/PONG exchange after a mismatch (keys stay loaded)
    const retryVerify = () => {
        sendVerifyPacket();
    };

    // Stable identity: SendErrorToast's auto-dismiss timer depends on this
    const dismissSendError = useCallback(() => setLastSendError(null), []);
    const dismissConnectionNotice = useCallback(() => setConnectionNotice(null), []);

    // Try to load the self public key from storage and send it unencrypted
    const sendAuth = async (device: ClipboardDevice): Promise<void> => {
        if (!pktCharRef.current) return;

        try {
            const selfPublicKey = await loadBase64(device.macAddress!, "SelfPublicKey");

            // If the public key is found send it to verify auth
            if (selfPublicKey) {
                sendUnencrypted(selfPublicKey as string);
            }

        } catch (error) {
            console.error(error);
        }
    };

    // Subscribe to the semaphore notification and attach its event listener
    const subscribeToResponse = async (responseChar: BluetoothRemoteGATTCharacteristic, deviceObj: ClipboardDevice): Promise<void> => {
        try {
            await responseChar.startNotifications();
            responseChar.addEventListener("characteristicvaluechanged", async (event: Event) => {
                const target = event.target as BluetoothRemoteGATTCharacteristic;
                const responsePacketBytes = target.value!;

                // Convert to Uint8Array and log in base64
                const bytesArray = new Uint8Array(responsePacketBytes.buffer, responsePacketBytes.byteOffset, responsePacketBytes.byteLength);

                var responsePacket = unpackResponsePacket(bytesArray);

                // Firmware before 0.11.0 has no DeviceInfo: take the version from its first response
                if (firmwareVersionRef.current === null && responsePacket.firmwareVersion) {
                    applyFirmwareVersion(responsePacket.firmwareVersion);
                }
                if (!versionSupportedRef.current) return;

                dispatchToWaiters(responsePacket);

                if (responsePacket.responseType === ToothPacketPB.ResponsePacket_ResponseType.CHALLENGE) {
                    // Firmware >= 0.10.0: verify the derived key via VERIFY/PONG
                    // before trusting the connection. Older firmware would drop
                    // the VERIFY and the timeout would false-positive a mismatch.
                    if (supportsVerify(firmwareVersionRef.current ?? "")) {
                        await startVerification(deviceObj, responsePacket.challengeData as Uint8Array<ArrayBuffer>);
                    } else {
                        await loadKeys(deviceObj.macAddress!, responsePacket.challengeData as Uint8Array<ArrayBuffer>);
                        setStatus(ConnectionStatus.ready);
                    }
                }

                else if (responsePacket.responseType === ToothPacketPB.ResponsePacket_ResponseType.PEER_KNOWN) {
                    if (supportsVerify(firmwareVersionRef.current ?? "")) {
                        await startVerification(deviceObj);
                    } else {
                        console.log("Authentication successful");
                        setStatus(ConnectionStatus.ready);
                    }
                }

                else if (responsePacket.responseType === ToothPacketPB.ResponsePacket_ResponseType.PEER_UNKNOWN) {
                    console.log("Peer declined auth, authentication failed");
                    setStatus(ConnectionStatus.connected);
                }

                else if (responsePacket.responseType === ToothPacketPB.ResponsePacket_ResponseType.PONG) {
                    // Only a PONG echoing our in-flight nonce proves the key match
                    const expected = verifyNonceRef.current;
                    const echoed = responsePacket.challengeData;
                    if (expected && echoed && expected.length === echoed.length
                        && expected.every((byte, i) => byte === echoed[i])) {
                        clearVerifyTimer();
                        setStatus(ConnectionStatus.ready);
                    }
                }

                // The device closes the connection right after either of these (Allow takeover setting)
                else if (responsePacket.responseType === ToothPacketPB.ResponsePacket_ResponseType.TAKEN_OVER) {
                    setConnectionNotice("Another paired device took over this ToothPaste.");
                }

                else if (responsePacket.responseType === ToothPacketPB.ResponsePacket_ResponseType.BUSY) {
                    setConnectionNotice("This ToothPaste is connected to another device. Only devices already paired with it can take over.");
                }

                else if (responsePacket.responseType === ToothPacketPB.ResponsePacket_ResponseType.DECRYPT_FAILED) {
                    console.error("Device reports decryption failure (key mismatch)");
                    clearVerifyTimer();
                    setStatus(ConnectionStatus.mismatch);
                }


                // If there is a promise to be resolved, resolve it
                if (readyToReceive.current.resolve) {
                    readyToReceive.current.resolve(); // Signal the next packet can send
                    readyToReceive.current.promise = null; // Reset
                    readyToReceive.current.resolve = null;
                }
            });
        } catch (err) {
            console.error(
                "Failed to subscribe to semaphore notifications:",
                err
            );
        }
    };

    // Connecting to a clipboard device using WEB BLE
    const connectToDevice = async (): Promise<void> => {
        try {
            // Look for devices advertising the toothpaste service uuid
            const device = await navigator.bluetooth.requestDevice({
                //acceptAllDevices: true,
                filters: [{ services: [serviceUUID] }],
            }) as ClipboardDevice;

            // Set an on disconnect listener
            device.addEventListener("gattserverdisconnected", () => {
                clearVerifyTimer(); // Cancel any in-flight VERIFY exchange
                rejectAllWaiters("Device disconnected"); // Fail requests still waiting for a reply
                sendErrorShownRef.current = false; // Re-arm the send-failure toast
                setStatus(ConnectionStatus.disconnected); // Set status to disconnected
                setPairingMode(ToothPacketPB.DeviceInfo_PairingMode.SECURE);
                deviceInfoCharRef.current = null;
                firmwareVersionRef.current = null;
                versionSupportedRef.current = true;
                setFirmwareVersion(null);
                setDevice(null); // Clear the device object, not doing this causes inconsistent connections when trying to reconnect

                console.log("Clipboard Disconnected");
            });

            // Try to connect
            if (!device.gatt!.connected) {
                await device.gatt!.connect();
            }

            const server = device.gatt!;
            await new Promise<void>(r => setTimeout(r, 200)); // Wait a bit before getting any GATT information

            // Get device info, retry on fail for each
            const service = await getServiceWithRetry(server, serviceUUID);
            pktCharRef.current = await getCharacteristicWithRetry(service, packetCharacteristicUUID);
            const semChar = await getCharacteristicWithRetry(service, hidSemaphorepktCharacteristicUUID);
            const MACChar = await getCharacteristicWithRetry(service, macAddressCharacteristicUUID);

            // Get the MAC address for the newly connected device (bypass mac obfuscation in WEB BLE)
            const dataView = await MACChar.readValue();
            let macStr = '';
            for (let i = 0; i < dataView.byteLength; i++) {
                macStr += dataView.getUint8(i).toString(16).padStart(2, '0');
            }
            device.macAddress = macStr;

            // DeviceInfo: pairing mode and firmware version. Firmware without it
            // (< 0.11.0) only pairs in secure mode and reports its version in responses
            firmwareVersionRef.current = null;
            versionSupportedRef.current = true;
            const info = await readDeviceInfo(service);
            setPairingMode(info?.pairingMode ?? ToothPacketPB.DeviceInfo_PairingMode.SECURE);
            if (info) {
                applyFirmwareVersion(info.firmwareVersion);
            }

            setServer(server);
            setpktCharacteristic(pktCharRef.current);
            setDevice(device);

            console.log("Connected to device:", device.name, "MAC:", device.macAddress);
            await subscribeToResponse(semChar, device); // Subscribe to the BLE characteristic that notifies when a HID message has finished sending

            // Don't authenticate with firmware this web app can't talk to
            if (!versionSupportedRef.current) return;

            // Get the MAC : PubKey mapping from storage, if we don't have it we need to pair first
            if (!(await keyExists(device.macAddress))) {
                console.error("ECDH keys not found for device", device.macAddress);
                setStatus(ConnectionStatus.connected);
            }

            // Else send auth and wait for semaphore to receive salt before loading keys
            else {
                await sendAuth(device);
            }

        } catch (error) {
            console.error("Connection failed", error);

            // Only set status to disconnected if the device is not connected,
            // a ble scan cancel might fail but the device could still be connected
            if (!device || !device.gatt?.connected) {
                setStatus(ConnectionStatus.disconnected);
            }
        }
    };

    // Read DeviceInfo; null if the characteristic is missing (firmware < 0.11.0)
    const readDeviceInfo = async (service: BluetoothRemoteGATTService): Promise<ToothPacketPB.DeviceInfo | null> => {
        try {
            deviceInfoCharRef.current = await service.getCharacteristic(deviceInfoCharacteristicUUID);
            return await decodeDeviceInfo(deviceInfoCharRef.current);
        } catch {
            deviceInfoCharRef.current = null;
            return null;
        }
    };

    const decodeDeviceInfo = async (infoChar: BluetoothRemoteGATTCharacteristic): Promise<ToothPacketPB.DeviceInfo> => {
        const value = await infoChar.readValue();
        return fromBinary(ToothPacketPB.DeviceInfoSchema, new Uint8Array(value.buffer, value.byteOffset, value.byteLength));
    };

    // Record the firmware version and check it once; unsupported firmware stops the connection here
    const applyFirmwareVersion = (version: string) => {
        firmwareVersionRef.current = version;
        setFirmwareVersion(version);
        console.log("Firmware version:", version);
        if (!isVersionCompatible(version, supportedFirmwareVersions)) {
            console.error("Incompatible firmware version:", version);
            versionSupportedRef.current = false;
            setStatus(ConnectionStatus.unsupported);
        }
    };

    // Re-read the pairing mode (it changes with the unsecured mode setting)
    const refreshPairingMode = useCallback(async () => {
        const infoChar = deviceInfoCharRef.current;
        if (!infoChar) return;
        try {
            setPairingMode((await decodeDeviceInfo(infoChar)).pairingMode);
        } catch (e) {
            console.warn("[BLEContext] Re-reading device info failed:", e);
        }
    }, []);

    // Generic retry wrapper for async BLE calls
    const retryAsyncCall = async <TParam, TResult>(
        fn: (param: TParam) => Promise<TResult>,
        param: TParam,
        attempts = 3,
        warnMsg = "Retrying..."
    ): Promise<TResult> => {
        for (let i = 0; i < attempts; i++) {
            try {
                return await fn(param);
            } catch (err) {
                if (i < attempts - 1) {
                    console.warn(warnMsg, err);
                    await new Promise((r) => setTimeout(r, 300));
                } else {
                    throw err;
                }
            }
        }
        throw new Error("retryAsyncCall: exhausted attempts");
    };

    // Get service details, retry on fail
    const getServiceWithRetry = async (server: BluetoothRemoteGATTServer, uuid: BluetoothServiceUUID, attempts = 3): Promise<BluetoothRemoteGATTService> =>
        retryAsyncCall((uuid) => server.getPrimaryService(uuid), uuid, attempts, "Retrying service discovery...");

    // Get characteristic details, retry on fail
    const getCharacteristicWithRetry = async (service: BluetoothRemoteGATTService, characteristicUUID: BluetoothCharacteristicUUID, attempts = 3): Promise<BluetoothRemoteGATTCharacteristic> =>
        retryAsyncCall((characteristicUUID) => service.getCharacteristic(characteristicUUID), characteristicUUID, attempts, "Retrying characteristic discovery...");

    const contextValue: BLEContextValue = useMemo(() => ({
        device,
        server,
        pktCharacteristic,
        status,
        connectToDevice,
        readyToReceive,
        sendEncrypted,
        sendUnencrypted,
        pairingMode,
        firmwareVersion,
        refreshPairingMode,
        sendCodePair,
        waitForResponse,
        retryVerify,
        lastSendError,
        dismissSendError,
        connectionNotice,
        dismissConnectionNotice,
    }), [device, server, pktCharacteristic, status, connectToDevice, readyToReceive, sendEncrypted, sendUnencrypted, pairingMode, firmwareVersion, refreshPairingMode, sendCodePair, waitForResponse, retryVerify, lastSendError, dismissSendError, connectionNotice, dismissConnectionNotice]);

    return (
        <BLEContext.Provider value={contextValue}>
            {children}
        </BLEContext.Provider>
    );
}
