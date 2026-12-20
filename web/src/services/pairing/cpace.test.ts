import { describe, it, expect } from "vitest";
import { create } from "@bufbuild/protobuf";

import {
    calculateGenerator,
    confirmTag,
    iskInitiatorResponder,
    randomScalar,
    scalarMultVfy,
    shareFromScalar,
    concatBytes,
} from "./cpace";
import {
    CODE_PAIR_CI,
    CodePairFailure,
    exchangeShares,
    isValidCode,
    normalizeCode,
    requestCode,
    sendConfirm,
} from "./codePairing";
import type { CodePairTransport } from "./codePairing";
import {
    DataPacket_PacketID,
    ResponsePacketSchema,
    ResponsePacket_CodePairError,
    ResponsePacket_ResponseType,
} from "../packetService/toothpacket/toothpacket_pb.js";
import type { ResponsePacket } from "../packetService/toothpacket/toothpacket_pb.js";

const hex = (s: string) => Uint8Array.from(s.match(/../g)!.map((b) => parseInt(b, 16)));
const toHex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
const leScalar = (s: string) => hex(s).reduceRight((acc, byte) => (acc << 8n) | BigInt(byte), 0n);

// draft-irtf-cfrg-cpace-20 Appendix B.3 (ristretto255 / SHA-512). Ta/Tb are the
// section 9.4 confirmation tags for the same inputs, computed independently with
// Python hashlib/hmac; firmware/components/cpace/cpace.c checks the same values.
const TV = {
    PRS: "50617373776f7264",
    CI: "0b415f696e69746961746f720b425f726573706f6e646572",
    sid: "7e4b4791d6a8ef019b936c79fb7f2c57",
    g: "222b6b195fe84b1652badb6f6a3ae3d24341e7306967f0b8115b40d5698c7e56",
    ya: "da3d23700a9e5699258aef94dc060dfda5ebb61f02a5ea77fad53f4ff0976d08",
    ADa: "414461",
    Ya: "d6bac480f2c386c394efc7c47adb9925dcd2630b64f240c50f8d0eec482b9157",
    yb: "d2316b454718c35362d83d69df6320f38578ed5984651435e2949762d900b80d",
    ADb: "414462",
    Yb: "3ea7e0b19560d7c0b0f5734f63b955286dfa8232b5ebe63324e2d9e7433f7258",
    K: "80b69a8a76457ab6a4d7f887a4bf6b55a2f80ac19c333f917a05fc9887c8b40f",
    ISK_IR: "b69effbf61b51d56401c0f65601abe428de8206feaaf0e32198896dcae7b35cd2b38950a39dfd5d4a79164614c2984f7daa460b588c1e80c3fa2068af7900447",
    Ta: "30478d28d83ae3b214295e91f4a3eb62999a8ed94575075db4a7d3bc3e4d26f16c51adba12dc7771372637a46b5134e0937cddd7d820bfdd83be335e339eb57a",
    Tb: "e927a7da291676f8878caae9cb70407d2f14117e6f9ff9adcfda797c4bcf2bd2fefd2ca3f2ddcce81b7386996c895b2f359010cc92069d5ff4ad49a977de79a6",
};

describe("CPace ristretto255/SHA-512 test vectors", () => {
    const prs = hex(TV.PRS), ci = hex(TV.CI), sid = hex(TV.sid);

    it("derives the generator", async () => {
        const g = await calculateGenerator(prs, ci, sid);
        expect(toHex(g.toBytes())).toBe(TV.g);
    });

    it("computes both shares from the fixed scalars", async () => {
        expect(toHex(await shareFromScalar(leScalar(TV.ya), prs, ci, sid))).toBe(TV.Ya);
        expect(toHex(await shareFromScalar(leScalar(TV.yb), prs, ci, sid))).toBe(TV.Yb);
    });

    it("both sides reach the same K", () => {
        expect(toHex(scalarMultVfy(leScalar(TV.ya), hex(TV.Yb)))).toBe(TV.K);
        expect(toHex(scalarMultVfy(leScalar(TV.yb), hex(TV.Ya)))).toBe(TV.K);
    });

    it("derives the initiator/responder ISK", async () => {
        const isk = await iskInitiatorResponder(sid, hex(TV.K), hex(TV.Ya), hex(TV.ADa), hex(TV.Yb), hex(TV.ADb));
        expect(toHex(isk)).toBe(TV.ISK_IR);
    });

    it("computes the confirmation tags", async () => {
        const isk = hex(TV.ISK_IR);
        expect(toHex(await confirmTag(isk, sid, hex(TV.Ya), hex(TV.ADa)))).toBe(TV.Ta);
        expect(toHex(await confirmTag(isk, sid, hex(TV.Yb), hex(TV.ADb)))).toBe(TV.Tb);
    });

    it("rejects the identity share", () => {
        expect(() => scalarMultVfy(leScalar(TV.ya), new Uint8Array(32))).toThrow();
    });
});

describe("code entry", () => {
    it("normalizes case and spacing", () => {
        expect(normalizeCode(" BCD fgh\n")).toBe("bcdfgh");
    });

    it("accepts only six letters from the device alphabet", () => {
        expect(isValidCode("bcdfgh")).toBe(true);
        expect(isValidCode("bcdfg")).toBe(false);
        expect(isValidCode("bcdfga")).toBe(false); // 'a' moves on AZERTY, never used
    });
});

// A stand-in for the device's side of ble_codepair.cpp
function fakeDevice(deviceCode: string) {
    const devicePub = concatBytes(new Uint8Array([0x02]), crypto.getRandomValues(new Uint8Array(32)));
    const pending: { types: ResponsePacket_ResponseType[]; resolve: (p: ResponsePacket) => void }[] = [];
    let sid = new Uint8Array(0);
    let isk = new Uint8Array(0);
    let Ya = new Uint8Array(0), webPub = new Uint8Array(0);
    let confirmed = false;

    const reply = (responseType: ResponsePacket_ResponseType, challengeData: Uint8Array, codePairError = ResponsePacket_CodePairError.CP_NONE) => {
        const packet = create(ResponsePacketSchema, { responseType, challengeData, codePairError });
        const i = pending.findIndex((w) => w.types.includes(responseType));
        if (i >= 0) pending.splice(i, 1)[0].resolve(packet);
    };

    const transport: CodePairTransport = {
        waitFor: (types) => new Promise((resolve) => pending.push({ types, resolve })),
        send: async (packetID, payload) => {
            if (packetID === DataPacket_PacketID.CODE_PAIR_START) {
                sid = concatBytes(payload, crypto.getRandomValues(new Uint8Array(16)));
                reply(ResponsePacket_ResponseType.CODE_PAIR_READY, sid.slice(16));
            }
            else if (packetID === DataPacket_PacketID.CODE_PAIR_SHARE) {
                Ya = payload.slice(0, 32);
                webPub = payload.slice(32);
                const yb = randomScalar();
                const prs = new TextEncoder().encode(deviceCode);
                const Yb = await shareFromScalar(yb, prs, CODE_PAIR_CI, sid);
                const K = scalarMultVfy(yb, Ya);
                isk = await iskInitiatorResponder(sid, K, Ya, webPub, Yb, devicePub);
                const Tb = await confirmTag(isk, sid, Yb, devicePub);
                reply(ResponsePacket_ResponseType.CODE_PAIR_RESPONSE, concatBytes(Yb, devicePub, Tb));
            }
            else if (packetID === DataPacket_PacketID.CODE_PAIR_CONFIRM) {
                const expected = await confirmTag(isk, sid, Ya, webPub);
                confirmed = toHex(expected) === toHex(payload);
            }
        },
    };
    return { transport, devicePub, wasConfirmed: () => confirmed };
}

// A throwaway uncompressed P-256 public key for the web side
async function webPublicKey(): Promise<Uint8Array<ArrayBuffer>> {
    const pair = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]);
    return new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
}

describe("code pairing protocol", () => {
    it("pairs when the codes match and authenticates the device key", async () => {
        const device = fakeDevice("bcdfgh");
        const session = await requestCode(device.transport);
        const result = await exchangeShares(device.transport, session, "BCD FGH", await webPublicKey());
        expect(toHex(result.devicePublicKey)).toBe(toHex(device.devicePub));
        await sendConfirm(device.transport, result);
        expect(device.wasConfirmed()).toBe(true);
    });

    it("detects a wrong code before sending anything the device would accept", async () => {
        const device = fakeDevice("bcdfgh");
        const session = await requestCode(device.transport);
        await expect(exchangeShares(device.transport, session, "bcdfgk", await webPublicKey()))
            .rejects.toMatchObject({ reason: "wrong-code" } satisfies Partial<CodePairFailure>);
    });
});
