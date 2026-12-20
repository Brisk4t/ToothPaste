/**
 * Code pairing, web (initiator) side. The device types a one-time 6-letter
 * code on the host; the person enters it here, and CPace (./cpace.ts) proves
 * both sides used the same code while authenticating both P-256 public keys.
 *
 *   web -> CODE_PAIR_START    nonceA (16)
 *   dev -> CODE_PAIR_READY    nonceB (16)                  sid = nonceA || nonceB
 *   web -> CODE_PAIR_SHARE    Ya (32) || webPub (65)       ADa = webPub
 *   dev -> CODE_PAIR_RESPONSE Yb (32) || devPub (33) || Tb (64)   ADb = devPub
 *   web -> CODE_PAIR_CONFIRM  Ta (64)
 *   dev -> CHALLENGE (salt), then the usual VERIFY/PONG
 *
 * Mirrors firmware/components/ble/ble_codepair.cpp.
 */
import {
    DataPacket_PacketID,
    ResponsePacket_CodePairError,
    ResponsePacket_ResponseType,
} from "../packetService/toothpacket/toothpacket_pb.js";
import type { ResponsePacket } from "../packetService/toothpacket/toothpacket_pb.js";
import {
    CPACE_POINT_BYTES,
    CPACE_TAG_BYTES,
    bytesEqual,
    concatBytes,
    confirmTag,
    iskInitiatorResponder,
    randomScalar,
    scalarMultVfy,
    shareFromScalar,
} from "./cpace";

/** CPace channel identifier; must match CPACE_CI in ble_codepair.cpp */
export const CODE_PAIR_CI = new TextEncoder().encode("ToothPaste code pairing v1");

/** Letters the device draws codes from (same keys on QWERTY, QWERTZ and AZERTY) */
export const CODE_ALPHABET = "bcdefghjknprstuvx";
export const CODE_LENGTH = 6;
export const NONCE_LENGTH = 16;
export const WEB_PUBKEY_LENGTH = 65;
export const DEVICE_PUBKEY_LENGTH = 33;

// How long to wait for each device reply
export const START_TIMEOUT_MS = 4000;
export const SHARE_TIMEOUT_MS = 6000;

/** Why a code pairing step failed */
export type CodePairFailureReason =
    | ResponsePacket_CodePairError // reported by the device
    | "no-response"                // device didn't answer (likely firmware without code pairing)
    | "wrong-code"                 // the device's tag didn't match: the code entered was wrong
    | "bad-response";              // malformed reply

export class CodePairFailure extends Error {
    constructor(public readonly reason: CodePairFailureReason, message: string) {
        super(message);
        this.name = "CodePairFailure";
    }
}

/** How the protocol talks to the device; BLEContext provides the real one */
export interface CodePairTransport {
    send(packetID: DataPacket_PacketID, payload: Uint8Array<ArrayBuffer>): Promise<void>;
    /** Resolve with the next response of one of these types; register before sending */
    waitFor(types: ResponsePacket_ResponseType[], timeoutMs: number): Promise<ResponsePacket>;
}

/** Lowercase the input and drop whitespace (Caps Lock or spacing while typing) */
export function normalizeCode(input: string): string {
    return input.replace(/\s+/g, "").toLowerCase();
}

/** True if the string is a complete code from the device's alphabet */
export function isValidCode(code: string): boolean {
    return code.length === CODE_LENGTH && [...code].every((c) => CODE_ALPHABET.includes(c));
}

// Send a packet and wait for the matching reply (or CODE_PAIR_FAILED)
async function request(
    t: CodePairTransport,
    packetID: DataPacket_PacketID,
    payload: Uint8Array<ArrayBuffer>,
    expected: ResponsePacket_ResponseType,
    timeoutMs: number,
): Promise<Uint8Array> {
    const reply = t.waitFor([expected, ResponsePacket_ResponseType.CODE_PAIR_FAILED], timeoutMs);
    await t.send(packetID, payload);

    let packet: ResponsePacket;
    try {
        packet = await reply;
    } catch {
        throw new CodePairFailure("no-response", "The device didn't respond");
    }
    if (packet.responseType === ResponsePacket_ResponseType.CODE_PAIR_FAILED) {
        throw new CodePairFailure(packet.codePairError, "The device refused the pairing step");
    }
    return packet.challengeData;
}

/** Session values carried from requestCode() to exchangeShares() */
export interface CodePairSession {
    sid: Uint8Array<ArrayBuffer>; // nonceA || nonceB
}

/** Ask the device to type a fresh code on the host */
export async function requestCode(t: CodePairTransport): Promise<CodePairSession> {
    const nonceA = crypto.getRandomValues(new Uint8Array(NONCE_LENGTH));
    const nonceB = await request(t, DataPacket_PacketID.CODE_PAIR_START, nonceA,
        ResponsePacket_ResponseType.CODE_PAIR_READY, START_TIMEOUT_MS);
    if (nonceB.length !== NONCE_LENGTH) {
        throw new CodePairFailure("bad-response", "Malformed CODE_PAIR_READY");
    }
    return { sid: concatBytes(nonceA, nonceB) };
}

/** Result of a successful share exchange */
export interface CodePairResult {
    devicePublicKey: Uint8Array; // compressed P-256 (33), authenticated by the code
    confirmTag: Uint8Array<ArrayBuffer>; // Ta, to send in CODE_PAIR_CONFIRM
}

/**
 * Run our half of CPace with the entered code. Throws CodePairFailure
 * ("wrong-code") if the device's tag shows it holds a different code.
 * webPublicKey is our uncompressed P-256 key (65), the one enrolled on success.
 */
export async function exchangeShares(
    t: CodePairTransport,
    session: CodePairSession,
    code: string,
    webPublicKey: Uint8Array<ArrayBuffer>,
): Promise<CodePairResult> {
    if (webPublicKey.length !== WEB_PUBKEY_LENGTH || webPublicKey[0] !== 0x04) {
        throw new Error("Web public key must be an uncompressed P-256 point");
    }
    const prs = new TextEncoder().encode(normalizeCode(code));

    const ya = randomScalar();
    const Ya = await shareFromScalar(ya, prs, CODE_PAIR_CI, session.sid);

    const reply = await request(t, DataPacket_PacketID.CODE_PAIR_SHARE, concatBytes(Ya, webPublicKey),
        ResponsePacket_ResponseType.CODE_PAIR_RESPONSE, SHARE_TIMEOUT_MS);
    if (reply.length !== CPACE_POINT_BYTES + DEVICE_PUBKEY_LENGTH + CPACE_TAG_BYTES) {
        throw new CodePairFailure("bad-response", "Malformed CODE_PAIR_RESPONSE");
    }
    const Yb = reply.slice(0, CPACE_POINT_BYTES);
    const devicePublicKey = reply.slice(CPACE_POINT_BYTES, CPACE_POINT_BYTES + DEVICE_PUBKEY_LENGTH);
    const Tb = reply.slice(CPACE_POINT_BYTES + DEVICE_PUBKEY_LENGTH);

    let K: Uint8Array;
    try {
        K = scalarMultVfy(ya, Yb);
    } catch {
        throw new CodePairFailure("bad-response", "Invalid device share");
    }

    // ISK binds both shares and both P-256 keys; Tb proves the device used the same code
    const isk = await iskInitiatorResponder(session.sid, K, Ya, webPublicKey, Yb, devicePublicKey);
    const expectedTb = await confirmTag(isk, session.sid, Yb, devicePublicKey);
    if (!bytesEqual(expectedTb, Tb)) {
        throw new CodePairFailure("wrong-code", "The code doesn't match");
    }

    return {
        devicePublicKey,
        confirmTag: await confirmTag(isk, session.sid, Ya, webPublicKey),
    };
}

/** Send Ta; the device answers with CHALLENGE (handled by BLEContext) or CODE_PAIR_FAILED */
export async function sendConfirm(t: CodePairTransport, result: CodePairResult): Promise<void> {
    await t.send(DataPacket_PacketID.CODE_PAIR_CONFIRM, result.confirmTag);
}

/** Human-readable explanation for a failure */
export function describeCodePairFailure(reason: CodePairFailureReason): string {
    switch (reason) {
        case "no-response":
            return "The device didn't answer. Try again.";
        case "wrong-code":
        case ResponsePacket_CodePairError.CP_WRONG_CODE:
            return "That code doesn't match. Get a new code and try again.";
        case ResponsePacket_CodePairError.CP_RATE_LIMITED:
            return "The device is limiting pairing attempts. Wait a little and try again.";
        case ResponsePacket_CodePairError.CP_TIMED_OUT:
            return "The code expired. Get a new code.";
        case ResponsePacket_CodePairError.CP_NOT_ALLOWED:
            return "The device is in secure mode now. Reconnect to pair with its pairing key.";
        case ResponsePacket_CodePairError.CP_INTERNAL:
            return "The device couldn't create a pairing key. Try again, and restart the device if it keeps failing.";
        default:
            return "Pairing got out of step. Get a new code and try again.";
    }
}
