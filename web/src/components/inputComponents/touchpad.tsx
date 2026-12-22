import { useState, useRef, useEffect } from "react";
import type { ReactNode } from "react";
import { Typography } from "@material-tailwind/react";
import { ClickButtonGroup } from "../shared/buttons";
import type { ClickButtonConfig } from "../shared/buttons";
import { KeyComposer } from "./sharedComponents";
import { ArrowUpOnSquareStackIcon, CursorArrowRaysIcon } from "@heroicons/react/24/outline";

interface TouchpadProps {
    captureMouse: boolean;
    commandPassthrough: boolean;
    onTouchStart: (e: TouchEvent) => void;
    onTouchMove: (e: TouchEvent) => void;
    onTouchEnd: (e: TouchEvent) => void;
    onSendMouseClick: (leftClick: number, rightClick: number) => void;
    onSendKeyboardShortcut: (keySequence: string[]) => void;
    onSendScroll?: (delta: number) => void;
    leftButtonColumn?: ReactNode;
    rightButtonColumn?: ReactNode;
}

export default function Touchpad({
    captureMouse,
    commandPassthrough,
    onTouchStart,
    onTouchMove,
    onTouchEnd,
    onSendMouseClick,
    onSendKeyboardShortcut,
    onSendScroll,
    leftButtonColumn,
    rightButtonColumn,
}: TouchpadProps) {
    // Two-finger scroll: tracks the vertical midpoint of both fingers between moves
    const lastTwoFingerMidYRef = useRef<number | null>(null);
    const touchSurfaceRef = useRef<HTMLDivElement | null>(null);
    const PIXELS_PER_SCROLL_STEP = 20; // finger travel for one wheel notch

    // Mouse button configuration and handlers
    const MOUSE_BUTTONS: ClickButtonConfig[] = [
        { id: 'left', label: 'Left', flex: 2, rounded: 'rounded-bl-xl' },
        { id: 'mid', label: 'Mid', flex: 1, rounded: '' },
        { id: 'right', label: 'Right', flex: 2, rounded: 'rounded-br-xl' }
    ];

    const MOUSE_PRESS_MAP: Record<string, [number, number]> = {
        'left': [1, 0],
        'mid': [0, 0],
        'right': [0, 1]
    };

    const MOUSE_RELEASE_MAP: Record<string, [number, number]> = {
        'left': [2, 0],
        'mid': [0, 0],
        'right': [0, 2]
    };

    const handleMouseButtonPress = (buttonId: string | number) => {
        if (!captureMouse) return;
        const [leftClick, rightClick] = MOUSE_PRESS_MAP[buttonId];
        onSendMouseClick(leftClick, rightClick);
    };

    const handleMouseButtonRelease = (buttonId: string | number) => {
        if (!captureMouse) return;
        const [leftClick, rightClick] = MOUSE_RELEASE_MAP[buttonId];
        onSendMouseClick(leftClick, rightClick);
    };

    // Vertical midpoint between the first two fingers
    const getFingerMidY = (touches: TouchList): number => {
        return (touches[0].clientY + touches[1].clientY) / 2;
    };

    const handleTouchStart = (e: TouchEvent) => {
        lastTwoFingerMidYRef.current = null; // Finger count changed: restart the scroll baseline
        onTouchStart(e);
    };

    const handleTouchMove = (e: TouchEvent) => {
        // Two fingers dragging together scroll; content follows the fingers like on a phone
        if (e.touches.length === 2 && onSendScroll && captureMouse) {
            e.preventDefault();
            const midY = getFingerMidY(e.touches);

            if (lastTwoFingerMidYRef.current !== null) {
                // Fingers up (negative dy) scrolls down (negative wheel). Fractional steps are
                // accumulated by the mouse handler, so slow drags still scroll.
                const steps = (midY - lastTwoFingerMidYRef.current) / PIXELS_PER_SCROLL_STEP;
                if (steps !== 0) {
                    onSendScroll(steps);
                }
            }

            lastTwoFingerMidYRef.current = midY;
        }
        else {
            // Single touch - normal cursor movement
            e.preventDefault();
            lastTwoFingerMidYRef.current = null;
            onTouchMove(e);
        }
    };

    const handleTouchEnd = (e: TouchEvent) => {
        lastTwoFingerMidYRef.current = null; // Finger count changed: restart the scroll baseline
        onTouchEnd(e);
    };

    // Attach non-passive event listeners
    useEffect(() => {
        const element = touchSurfaceRef.current;
        if (!element) return;

        element.addEventListener("touchstart", handleTouchStart, { passive: false });
        element.addEventListener("touchmove", handleTouchMove, { passive: false });
        element.addEventListener("touchend", handleTouchEnd, { passive: false });
        element.addEventListener("touchcancel", handleTouchEnd, { passive: false });

        return () => {
            element.removeEventListener("touchstart", handleTouchStart);
            element.removeEventListener("touchmove", handleTouchMove);
            element.removeEventListener("touchend", handleTouchEnd);
            element.removeEventListener("touchcancel", handleTouchEnd);
        };
    }, [captureMouse, onTouchStart, onTouchMove, onTouchEnd, onSendScroll]);

    return (
        <div className="desktop:hidden flex flex-col flex-1 my-4 rounded-xl transition-all border border-ash bg-ink relative group overflow-hidden">
            <div className="absolute top-2 left-2 z-30">
                {leftButtonColumn}
            </div>
            
            <div className="absolute top-2 right-2 z-30">
                {rightButtonColumn}
            </div>

            <div className="flex items-center justify-center opacity-70 pointer-events-none select-none text-text p-4 absolute left-0 right-0 top-1/2 -translate-y-1/2 w-full z-10 text-center gap-1">
                <CursorArrowRaysIcon className="h-10 w-10 opacity-70 text-text" />
                <Typography
                    type="h6"
                    className="font-light"
                    aria-hidden="true"
                >
                    {captureMouse ? "Drag to move cursor" : "Enable Mouse Capture To Use Touchpad"}
                </Typography>
            </div>

            {captureMouse && (
                <Typography
                    type="h6"
                    className="flex items-center justify-center mt-2 opacity-70 pointer-events-none select-none text-text whitespace-pre-wrap font-light absolute left-0 right-0 top-1/2 translate-y-3 w-full z-10 text-center"
                    aria-hidden="true"
                >
                    Tap to Click · Two fingers to scroll
                </Typography>
            )}

            {/* Mobile touch surface */}
            <div
                ref={touchSurfaceRef}
                className={`absolute inset-0 rounded-t-xl z-5 touch-none top-0 bottom-16 ${captureMouse ? "bg-background" : ""}`}
            />

            {/* Key Composer */}
            {commandPassthrough ? (
                <div className="absolute bottom-16 left-0 right-0 z-20">
                    <KeyComposer onSendKeyboardShortcut={onSendKeyboardShortcut} />
                </div>
            ) : (
                <div className="flex flex-col items-center justify-center text-center opacity-70 pointer-events-none select-none text-text px-2 py-1 absolute bottom-16 left-2 right-2 z-20 mb-2 gap-1"
                    >
                    <ArrowUpOnSquareStackIcon className="h-5 w-5 opacity-70 flex-shrink-0" />
                    <Typography
                        type="small"
                        className="font-light"
                        aria-hidden="true"
                    >
                        Enable Command Passthrough to use shortcuts
                    </Typography>
                </div>
            )}

            {/* Mobile Click Buttons - 2:1:2 ratio */}
            <ClickButtonGroup
                buttons={MOUSE_BUTTONS}
                onButtonPress={handleMouseButtonPress}
                onButtonRelease={handleMouseButtonRelease}
            />
        </div>
    );
}
