import { createKeyboardStream, createKeyCodePacket, createConsumerControlPacket } from '../packetService/packetFunctions';
import { HIDMap } from './HIDMap';
import type { SendEncrypted } from './mouseHandler';

/**
 * Keyboard input handler service
 * Handles all keyboard-related packet creation and sending
 * Pure backend logic - no UI updates
 */
export const keyboardHandler = {
    /**
     * Send keyboard string input
     */
    sendKeyboardString(input: string | string[], sendEncrypted: SendEncrypted) {
        const packets = createKeyboardStream(input);
        sendEncrypted(packets);
    },

    /**
     * Send keyboard key code with optional modifiers
     * @param modifiers - e.g. ['Control', 'Shift']
     */
    sendKeyCode(key: string, modifiers: string[] = [], sendEncrypted: SendEncrypted) {
        const keycode = new Uint8Array(8);

        // Add modifiers (up to 5) at indices 0-4
        if (Array.isArray(modifiers)) {
            for (let i = 0; i < Math.min(modifiers.length, 5); i++) {
                keycode[i] = HIDMap[modifiers[i]] || 0;
            }
        }

        // Add the key itself at index 5
        const keypress = HIDMap[key] || key;
        const keypressCode = typeof keypress === 'string' ? keypress.charCodeAt(0) : keypress;
        keycode[5] = keypressCode;

        // Only send if we have valid data
        const hasModifier = Array.isArray(modifiers) && modifiers.length > 0;
        if (hasModifier || HIDMap[key]) {
            const keyCodePacket = createKeyCodePacket(keycode);
            sendEncrypted(keyCodePacket);
            return true;
        }

        return false;
    },

    /**
     * Send special key (Backspace, Enter, Tab, Escape, etc.)
     */
    sendSpecialKey(specialKey: string, modifiers: string[] = [], sendEncrypted: SendEncrypted) {
        return this.sendKeyCode(specialKey, modifiers, sendEncrypted);
    },

    /**
     * Send a keyboard shortcut (combination of keys)
     */
    sendKeyboardShortcut(keySequence: string[], sendEncrypted: SendEncrypted) {
        if (!Array.isArray(keySequence) || keySequence.length === 0) {
            return false;
        }

        // Separate modifiers from the main key
        const modifiers: string[] = [];
        const keys: string[] = [];

        for (const key of keySequence) {
            if (['Control', 'Shift', 'Alt', 'Meta'].includes(key)) {
                modifiers.push(key);
            } else {
                keys.push(key);
            }
        }

        // Only modifiers (e.g. Win on its own): press them together, the last one as the key
        if (keys.length === 0) {
            return this.sendKeyCode(modifiers[modifiers.length - 1], modifiers.slice(0, -1), sendEncrypted);
        }

        // Send each key with the collected modifiers
        for (const key of keys) {
            // sendKeyCode leaves unmodified characters to be sent as text
            if (modifiers.length === 0 && key.length === 1) {
                this.sendKeyboardString(key, sendEncrypted);
            }
            else {
                this.sendKeyCode(key, modifiers, sendEncrypted);
            }
        }

        return true;
    },

    /**
     * Send a consumer control code (media controls, power, etc.)
     * @param hold - Whether to hold the key (default: false)
     */
    sendControlCode(controlCode: number, sendEncrypted: SendEncrypted, hold = false) {
        const controlPacket = createConsumerControlPacket(controlCode);
        sendEncrypted(controlPacket);

        if (!hold) {
            // If not holding, send a "key release" by sending 0
            const releasePacket = createConsumerControlPacket(0);
            sendEncrypted(releasePacket);
        }
    }
};
