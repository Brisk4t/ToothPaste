import { HIDMap } from './HIDMap';

// The device lets go of held keys after a second without news, so repeat them well within that
const REFRESH_MS = 300;
const MAX_KEYS = 6; // Besides modifiers, a USB keyboard report has room for 6 keys

// Modifier keys by physical key, so left and right stay apart
const MODIFIER_CODES: Record<string, number> = {
    ControlLeft: HIDMap.Control,
    ShiftLeft: HIDMap.Shift,
    AltLeft: HIDMap.Alt,
    MetaLeft: HIDMap.Meta,
    ControlRight: HIDMap.KEY_RIGHT_CTRL,
    ShiftRight: HIDMap.KEY_RIGHT_SHIFT,
    AltRight: HIDMap.KEY_RIGHT_ALT,
    MetaRight: HIDMap.KEY_RIGHT_GUI,
};

// The parts of a KeyboardEvent that matter here
export interface KeyPress {
    code: string; // Physical key: a release can carry a different `key` than its press
    key: string;
    ctrlKey: boolean;
    shiftKey: boolean;
    altKey: boolean;
    metaKey: boolean;
}

export interface HeldState {
    keys: number[]; // Modifiers, then keys from oldest to newest
    shiftFromLast: boolean;
}

interface HeldKey {
    usage: number;
    modifiers: number[]; // Pressed along with it
}

export const isModifierKey = (code: string) => code in MODIFIER_CODES;

// Code the firmware understands, or null for keys it can't press (e.g. é)
function usageOf({ code, key }: KeyPress): number | null {
    if (isModifierKey(code)) return MODIFIER_CODES[code];
    if (HIDMap[key]) return HIDMap[key];
    return key.length === 1 && key >= " " && key <= "~" ? key.charCodeAt(0) : null;
}

// Tracks which keys are down and tells the device whenever that changes
export class HeldKeys {
    private modifiers = new Map<string, number>(); // By physical key
    private keys = new Map<string, HeldKey>();
    private shiftFrom: string | null = null; // Key whose character decides Shift, until it or a Shift key changes
    private sending = 0;
    private refreshTimer: ReturnType<typeof setInterval> | null = null;

    constructor(private readonly send: (state: HeldState) => Promise<void> | void) {}

    isDown(code: string): boolean {
        return this.modifiers.has(code) || this.keys.has(code);
    }

    // Press a key; false if the device can't hold it
    press(event: KeyPress): boolean {
        const usage = usageOf(event);
        if (usage === null) return false;
        if (this.isDown(event.code)) this.release(event.code); // Its release never reached us

        if (isModifierKey(event.code)) {
            this.modifiers.set(event.code, usage);
            if (event.code.startsWith("Shift")) this.shiftFrom = null;
        }
        else {
            // Modifiers that are down but not sent themselves (e.g. the mouse pause key) still count here
            const modifiers: number[] = [];
            if (event.ctrlKey && !this.hasModifier("Control")) modifiers.push(HIDMap.Control);
            if (event.altKey && !this.hasModifier("Alt")) modifiers.push(HIDMap.Alt);
            if (event.metaKey && !this.hasModifier("Meta")) modifiers.push(HIDMap.Meta);
            if (event.shiftKey && !this.hasModifier("Shift")) modifiers.push(HIDMap.Shift);
            this.keys.set(event.code, { usage, modifiers });
            this.shiftFrom = event.key.length === 1 ? event.code : null;
        }
        this.changed();
        return true;
    }

    release(code: string): void {
        if (!this.isDown(code)) return;
        this.modifiers.delete(code);
        this.keys.delete(code);
        if (code === this.shiftFrom || code.startsWith("Shift")) this.shiftFrom = null;
        this.changed();
    }

    releaseAll(): void {
        if (this.modifiers.size + this.keys.size === 0) return;
        this.forget();
        this.changed();
    }

    // Drop everything without telling the device, which is gone
    forget(): void {
        this.modifiers.clear();
        this.keys.clear();
        this.shiftFrom = null;
        this.stopRefresh();
    }

    private hasModifier(name: string): boolean {
        return this.modifiers.has(`${name}Left`) || this.modifiers.has(`${name}Right`);
    }

    private state(): HeldState {
        const keys = [...this.keys.values()].slice(-MAX_KEYS);
        const modifiers = new Set([...this.modifiers.values(), ...keys.flatMap((k) => k.modifiers)]);
        return { keys: [...modifiers, ...keys.map((k) => k.usage)], shiftFromLast: this.shiftFrom !== null };
    }

    private changed(): void {
        void this.sendState();
        if (this.modifiers.size + this.keys.size === 0) {
            this.stopRefresh();
        }
        else if (!this.refreshTimer) {
            this.refreshTimer = setInterval(() => {
                if (this.sending === 0) void this.sendState(); // Don't pile up on a slow link
            }, REFRESH_MS);
        }
    }

    private async sendState(): Promise<void> {
        this.sending++;
        try {
            await this.send(this.state());
        }
        finally {
            this.sending--;
        }
    }

    private stopRefresh(): void {
        if (this.refreshTimer) clearInterval(this.refreshTimer);
        this.refreshTimer = null;
    }
}
