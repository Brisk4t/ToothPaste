import { createMouseStream } from '../packetService/packetFunctions';

export interface MouseFrame {
    x: number;
    y: number;
}

export type SendEncrypted = (payload: unknown, prefix?: number) => void | Promise<void>;

// Minimum gap between motion packets (~66 Hz): smooth cursor updates without
// flooding the firmware's 20-slot packet queue
const MIN_SEND_INTERVAL_MS = 15;

// Button state values understood by the firmware
export const BUTTON_NONE = 0;
export const BUTTON_PRESS = 1;
export const BUTTON_RELEASE = 2;

interface ButtonEvent {
    left: number;
    right: number;
}

/**
 * Streams mouse input to the device.
 *
 * Motion and scroll are accumulated (never dropped) and sent as one summed delta
 * per packet; sub-pixel remainders carry over to the next packet. Only one packet
 * is in flight at a time, so a slow BLE link coalesces motion instead of queueing
 * stale packets. Button changes skip the pacing delay and carry any motion that
 * happened before them, so clicks land where the cursor was.
 */
export class MouseHandler {
    private dx = 0;
    private dy = 0;
    private wheel = 0;
    private afterDx = 0; // Motion queued behind a pending button change
    private afterDy = 0;
    private buttonEvents: ButtonEvent[] = [];
    private sending = false;
    private timer: ReturnType<typeof setTimeout> | null = null;
    private lastSendAt = 0;

    // getSend is called per packet so the latest sendEncrypted is always used
    private sensitivity = 1; // motion multiplier (the device's mouse sensitivity setting)

    constructor(private readonly getSend: () => SendEncrypted) {}

    // Scale all later motion (1 = unchanged)
    setSensitivity(multiplier: number): void {
        this.sensitivity = multiplier > 0 ? multiplier : 1;
    }

    // Add relative pointer motion (CSS pixels, may be fractional)
    addMotion(x: number, y: number): void {
        x *= this.sensitivity;
        y *= this.sensitivity;

        // Hold motion back while a button change is queued so it can't ride along before it
        if (this.buttonEvents.length > 0) {
            this.afterDx += x;
            this.afterDy += y;
            return; // The pending button change already has a send scheduled
        }
        this.dx += x;
        this.dy += y;
        this.schedule(false);
    }

    // Add wheel movement in report units (may be fractional)
    addScroll(delta: number): void {
        this.wheel += delta;
        this.schedule(false);
    }

    // Queue a button change (BUTTON_PRESS / BUTTON_RELEASE / BUTTON_NONE per button)
    setButtons(left: number, right: number): void {
        if (left === BUTTON_NONE && right === BUTTON_NONE) return;
        this.buttonEvents.push({ left, right });
        this.schedule(true);
    }

    // Drop pending input and stop any scheduled send (e.g. on unmount)
    reset(): void {
        if (this.timer) clearTimeout(this.timer);
        this.timer = null;
        this.dx = this.dy = this.wheel = 0;
        this.afterDx = this.afterDy = 0;
        this.buttonEvents = [];
    }

    private hasPending(): boolean {
        return Math.abs(this.dx) >= 1 || Math.abs(this.dy) >= 1 || Math.abs(this.wheel) >= 1 || this.buttonEvents.length > 0;
    }

    // Arrange for the next packet to go out; an in-flight send reschedules itself when done
    private schedule(urgent: boolean): void {
        if (this.sending || !this.hasPending()) return;

        const wait = urgent ? 0 : Math.max(0, MIN_SEND_INTERVAL_MS - (performance.now() - this.lastSendAt));
        if (this.timer) {
            if (!urgent) return; // Already scheduled, motion will ride along
            clearTimeout(this.timer);
        }
        this.timer = setTimeout(() => {
            this.timer = null;
            void this.sendNext();
        }, wait);
    }

    // Take the integer part of the pending input and send it as one packet
    private async sendNext(): Promise<void> {
        if (this.sending || !this.hasPending()) return;
        this.sending = true;

        const x = Math.trunc(this.dx);
        const y = Math.trunc(this.dy);
        const wheel = Math.trunc(this.wheel);
        this.dx -= x;
        this.dy -= y;
        this.wheel -= wheel;

        // One button event per packet so press/release pairs are never collapsed
        const button = this.buttonEvents.shift() ?? { left: BUTTON_NONE, right: BUTTON_NONE };
        const frames: MouseFrame[] = (x !== 0 || y !== 0) ? [{ x, y }] : [];

        // Last queued button change is going out: motion held behind it can follow next
        if (this.buttonEvents.length === 0) {
            this.dx += this.afterDx;
            this.dy += this.afterDy;
            this.afterDx = this.afterDy = 0;
        }

        this.lastSendAt = performance.now();
        try {
            await this.getSend()(createMouseStream(frames, button.left, button.right, wheel));
        } finally {
            this.sending = false;
            // Remaining button events go out immediately, motion waits for the pacing gap
            this.schedule(this.buttonEvents.length > 0);
        }
    }
}
