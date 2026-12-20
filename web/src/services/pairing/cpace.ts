/**
 * CPace balanced PAKE, cipher suite CPACE-RISTR255-SHA512
 * (draft-irtf-cfrg-cpace-20), on @noble/curves ristretto255 + WebCrypto SHA-512.
 *
 * Both sides know a short code (PRS). Each sends a share computed from a
 * code-derived generator; they reach the same ISK only if the codes match.
 * A man-in-the-middle gets one online guess per run, nothing to test offline.
 *
 * Must stay byte-compatible with firmware/components/cpace/cpace.c; both are
 * checked against the same test vectors.
 */
import { ristretto255, ristretto255_hasher } from "@noble/curves/ed25519.js";

const Point = ristretto255.Point;
const ORDER = Point.Fn.ORDER; // ristretto255 group order

const enc = new TextEncoder();
const DSI = enc.encode("CPaceRistretto255");
const DSI_ISK = enc.encode("CPaceRistretto255_ISK");
const DSI_MAC = enc.encode("CPaceMac");
const HASH_BLOCK_BYTES = 128; // SHA-512 input block size (H.s_in_bytes)

export const CPACE_POINT_BYTES = 32;
export const CPACE_TAG_BYTES = 64;

/** Concatenate byte arrays */
export function concatBytes(...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let offset = 0;
    for (const p of parts) {
        out.set(p, offset);
        offset += p.length;
    }
    return out;
}

/** Unsigned LEB128 encoding of a length (the prefix lv_cat uses) */
function leb128(n: number): Uint8Array {
    const out: number[] = [];
    do {
        let byte = n & 0x7f;
        n = Math.floor(n / 128);
        if (n !== 0) byte |= 0x80;
        out.push(byte);
    } while (n !== 0);
    return Uint8Array.from(out);
}

/** lv_cat: each item prefixed with its LEB128 length */
function lvCat(...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
    return concatBytes(...parts.flatMap((p) => [leb128(p.length), p]));
}

async function sha512(data: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> {
    return new Uint8Array(await crypto.subtle.digest("SHA-512", data));
}

async function hmacSha512(key: Uint8Array<ArrayBuffer>, data: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> {
    const k = await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-512" }, false, ["sign"]);
    return new Uint8Array(await crypto.subtle.sign("HMAC", k, data));
}

/** Little-endian bytes to bigint */
function bytesToNumberLE(b: Uint8Array): bigint {
    let x = 0n;
    for (let i = b.length - 1; i >= 0; i--) x = (x << 8n) | BigInt(b[i]);
    return x;
}

/** bigint scalar to 32 little-endian bytes */
export function scalarToBytes(s: bigint): Uint8Array<ArrayBuffer> {
    const out = new Uint8Array(32);
    for (let i = 0; i < 32; i++) {
        out[i] = Number(s & 0xffn);
        s >>= 8n;
    }
    return out;
}

/** g = ristretto255 map of SHA-512(lv_cat(DSI, PRS, zero padding, CI, sid)) */
export async function calculateGenerator(prs: Uint8Array, ci: Uint8Array, sid: Uint8Array) {
    // Zero padding pushes PRS into the first hash block on its own
    const used = leb128(prs.length).length + prs.length + leb128(DSI.length).length + DSI.length + 1;
    const zpad = new Uint8Array(Math.max(0, HASH_BLOCK_BYTES - used));
    const h = await sha512(lvCat(DSI, prs, zpad, ci, sid));
    return ristretto255_hasher.deriveToCurve!(h); // RFC 9496 element derivation (64 uniform bytes)
}

/** Fresh uniform non-zero scalar below the group order */
export function randomScalar(): bigint {
    for (;;) {
        // 64 random bytes reduced mod L: bias is negligible (~2^-260)
        const s = bytesToNumberLE(crypto.getRandomValues(new Uint8Array(64))) % ORDER;
        if (s !== 0n) return s;
    }
}

/** Public share Y = y * g, encoded */
export async function shareFromScalar(y: bigint, prs: Uint8Array, ci: Uint8Array, sid: Uint8Array): Promise<Uint8Array> {
    const g = await calculateGenerator(prs, ci, sid);
    const Y = g.multiply(y);
    if (Y.is0()) throw new Error("CPace: identity share");
    return Y.toBytes();
}

/** K = y * peerY; throws if peerY isn't a valid encoding or K is the identity */
export function scalarMultVfy(y: bigint, peerY: Uint8Array): Uint8Array {
    let P;
    try {
        P = Point.fromBytes(peerY);
    } catch {
        throw new Error("CPace: invalid peer share");
    }
    const K = P.multiply(y);
    if (K.is0()) throw new Error("CPace: shared point is the identity");
    return K.toBytes();
}

/** ISK = SHA-512(lv_cat(DSI_ISK, sid, K) || lv_cat(Ya, ADa) || lv_cat(Yb, ADb)) */
export async function iskInitiatorResponder(
    sid: Uint8Array, K: Uint8Array,
    Ya: Uint8Array, ADa: Uint8Array,
    Yb: Uint8Array, ADb: Uint8Array,
): Promise<Uint8Array<ArrayBuffer>> {
    return sha512(concatBytes(lvCat(DSI_ISK, sid, K), lvCat(Ya, ADa), lvCat(Yb, ADb)));
}

/**
 * Key-confirmation tag (draft section 9.4):
 * mac_key = SHA-512("CPaceMac" || sid || ISK), tag = HMAC-SHA512(mac_key, lv_cat(Y, AD))
 * Each side tags the message it sent.
 */
export async function confirmTag(isk: Uint8Array, sid: Uint8Array, Y: Uint8Array, AD: Uint8Array): Promise<Uint8Array<ArrayBuffer>> {
    const macKey = await sha512(concatBytes(DSI_MAC, sid, isk));
    return hmacSha512(macKey, lvCat(Y, AD));
}

/** Constant-time byte comparison */
export function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
    if (a.length !== b.length) return false;
    let diff = 0;
    for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
    return diff === 0;
}
