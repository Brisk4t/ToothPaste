import { useState, useContext, useRef, useEffect } from 'react';
import { Button, Typography, Spinner } from "@material-tailwind/react";
import { KeyIcon, ExclamationTriangleIcon } from '@heroicons/react/24/outline';
import { BLEContext, ConnectionStatus } from '../../context/BLEContext';
import { ECDHContext } from '../../context/ECDHContext';
import { getErrorMessage } from '../../lib/utils';
import {
    CODE_LENGTH,
    CodePairFailure,
    describeCodePairFailure,
    exchangeShares,
    isValidCode,
    normalizeCode,
    requestCode,
    sendConfirm,
} from '../../services/pairing/codePairing';
import type { CodePairSession, CodePairTransport } from '../../services/pairing/codePairing';
import { ResponsePacket_ResponseType } from '../../services/packetService/toothpacket/toothpacket_pb.js';

interface CodePairingOverlayProps {
    onChangeOverlay: (overlay: string | null) => void;
}

// How long to wait for the device's answer to CODE_PAIR_CONFIRM
const CONFIRM_TIMEOUT_MS = 8000;

type Stage = "idle" | "requesting" | "enterCode" | "pairing" | "confirming";

// Pairing for devices in unsecured mode: the device types a one-time code on
// the host and the person enters it here (CPace, see services/pairing)
const CodePairingOverlay = ({ onChangeOverlay }: CodePairingOverlayProps) => {
    const { device, status, sendCodePair, waitForResponse } = useContext(BLEContext)!;
    const { beginCodePairingKeys, finishCodePairingKeys } = useContext(ECDHContext)!;
    const [stage, setStage] = useState<Stage>("idle");
    const [code, setCode] = useState("");
    const [error, setError] = useState<string | null>(null);
    const sessionRef = useRef<CodePairSession | null>(null);
    const inputRef = useRef<HTMLInputElement | null>(null);

    const transport: CodePairTransport = { send: sendCodePair, waitFor: waitForResponse };
    const busy = stage === "requesting" || stage === "pairing" || stage === "confirming";

    // Show a failure and go back to the start
    const fail = (e: unknown) => {
        sessionRef.current = null;
        setStage("idle");
        setError(e instanceof CodePairFailure ? describeCodePairFailure(e.reason) : 'Error: ' + getErrorMessage(e));
    };

    // Ask the device to type a fresh code on the host
    const getCode = async () => {
        setError(null);
        setCode("");
        sessionRef.current = null;
        // The device types into whatever has focus: if this page is open on that
        // computer, the code lands straight in the box
        inputRef.current?.focus();
        setStage("requesting");
        try {
            sessionRef.current = await requestCode(transport);
            setStage("enterCode");
            inputRef.current?.focus();
        } catch (e) {
            fail(e);
        }
    };

    // Run CPace with the entered code, store the keys, then confirm
    const submit = async () => {
        const entered = normalizeCode(code);
        if (!sessionRef.current || !isValidCode(entered) || busy) return;
        setError(null);
        setStage("pairing");
        try {
            const webPublicKey = await beginCodePairingKeys();
            const result = await exchangeShares(transport, sessionRef.current, entered, webPublicKey);
            await finishCodePairingKeys(result.devicePublicKey, device!.macAddress!);

            // The device answers CHALLENGE (the connection then verifies the keys and
            // this overlay closes once it's ready) or CODE_PAIR_FAILED
            const reply = waitForResponse([ResponsePacket_ResponseType.CHALLENGE, ResponsePacket_ResponseType.CODE_PAIR_FAILED], CONFIRM_TIMEOUT_MS);
            await sendConfirm(transport, result);
            setStage("confirming");
            const packet = await reply;
            if (packet.responseType === ResponsePacket_ResponseType.CODE_PAIR_FAILED) {
                throw new CodePairFailure(packet.codePairError, "Confirmation refused");
            }
        } catch (e) {
            fail(e);
        }
    };

    // A complete code (typed by hand or by the device) pairs right away;
    // submit reads the latest state itself, so only react to new input or a new session
    useEffect(() => {
        if (stage === "enterCode" && isValidCode(normalizeCode(code))) {
            void submit();
        }
    }, [stage, code]);

    // Keys that don't match after pairing: start over
    useEffect(() => {
        if (status === ConnectionStatus.mismatch && stage === "confirming") {
            fail(new Error("Pairing finished but the keys don't match. Get a new code and try again."));
        }
    }, [status]);

    // Close overlay if device disconnects
    useEffect(() => {
        if (!device) {
            onChangeOverlay(null);
        }
    }, [device, onChangeOverlay]);

    return (
        <div className="fixed inset-0 bg-ash/60 flex flex-col justify-center items-center z-[9999]" onClick={() => onChangeOverlay(null)}>
            <div className="bg-ink p-5 rounded-lg w-11/12 max-w-lg flex flex-col justify-center items-center shadow-lg relative" onClick={(e) => e.stopPropagation()}>
                {/* Close Button*/}
                <button
                    onClick={() => onChangeOverlay(null)}
                    className="absolute top-2.5 right-2.5 bg-transparent border-0 text-2xl cursor-pointer text-text"
                >
                ×
                </button>

                <Typography variant="h4" className="text-text font-header normal-case font-semibold">
                    <span className="text-dust">Pair Device - </span>
                    <span className="text-text">{device?.name ?? ""}</span>
                </Typography>

                <Typography variant="small" className="text-dust text-sm text-center mt-3">
                    Click Get code: your ToothPaste types a {CODE_LENGTH}-letter code on the computer
                    it's plugged into. Enter it here.
                </Typography>

                <input
                    ref={inputRef}
                    type="text"
                    autoComplete="off"
                    autoCapitalize="off"
                    spellCheck={false}
                    maxLength={CODE_LENGTH + 4}
                    placeholder={`${CODE_LENGTH}-letter code`}
                    value={code}
                    onChange={(e) => setCode(e.target.value)}
                    onKeyDown={(e) => { if (e.key === 'Enter') void submit(); }}
                    className='w-full h-12 text-text bg-ink border border-3 border-ash rounded-md p-2 my-4 font-body text-center text-2xl tracking-[0.4em] lowercase
                    focus:outline-none focus:border-primary focus:ring-primary-ash'
                />

                {error && (
                    <div className="w-full bg-orange/20 border border-orange rounded-md p-3 mb-2 flex items-start gap-2" role="alert">
                        <ExclamationTriangleIcon className="h-6 w-6 text-orange shrink-0" />
                        <Typography variant="h6" className="text-orange text-sm normal-case font-medium text-left">
                            {error}
                        </Typography>
                    </div>
                )}

                {/* This @material-tailwind/react version's Button type has no `loading` prop
                    (present in some other version's docs) — pre-existing usage kept as-is. */}
                <Button
                    onClick={() => { void (stage === "enterCode" ? submit() : getCode()); }}
                    // @ts-expect-error
                    loading={busy.toString()}
                    disabled={busy || (stage === "enterCode" && !isValidCode(normalizeCode(code)))}
                    className='w-full h-10 my-2 bg-primary text-text hover:bg-primary-ash focus:bg-primary-focus active:bg-primary-active
                     border-none flex items-center justify-center size-sm'>
                    <KeyIcon className={`h-7 w-7 mr-2 ${busy ? "hidden" : ""}`} />
                    <Spinner className={`h-7 w-7 mr-2 ${busy ? "" : "hidden"}`} />
                    <Typography variant="h6" className={`font-header text-text normal-case font-semibold ${busy ? "hidden" : ""}`}>
                        {stage === "enterCode" ? "Pair" : "Get code"}
                    </Typography>
                </Button>
            </div>
        </div>
    );
};

export default CodePairingOverlay;
