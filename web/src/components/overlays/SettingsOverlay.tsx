import { useContext, useEffect, useRef, useState } from 'react';
import type { FormEvent, KeyboardEvent } from 'react';
import { Typography, Spinner, Button } from "@material-tailwind/react";
import { ExclamationTriangleIcon, ArrowPathIcon, PencilIcon } from '@heroicons/react/24/outline';
import { BLEContext, ConnectionStatus } from '../../context/BLEContext';
import { useSettings } from '../../context/SettingsContext';
import type { DeviceSetting } from '../../context/SettingsContext';
import { SettingDescriptor_Type } from '../../services/packetService/toothpacket/toothpacket_pb.js';
import { createRenamePacket } from '../../services/packetService/packetFunctions';
import { composeKeyLabel } from '../../services/inputHandlers/composition';
import { pauseKeyLabel, setComposeKey, setPauseKey, useComposeKey, usePauseKey } from '../../services/keyBindings';
import { useIsTouch } from '../../services/useIsTouch';
import { enablePasswordProtection, hasPasswordMode } from '../../services/localSecurity/EncryptedStorage';
import { getErrorMessage } from '../../lib/utils';

interface SettingsOverlayProps {
    onChangeOverlay: (overlay: string | null) => void;
}

// Wait this long after the last slider movement before saving
const SLIDER_SAVE_DELAY_MS = 300;

// Longest name that still fits in the BLE advertisement
const MAX_NAME_LENGTH = 29;

// Device name in the title, with a pencil to rename it. The device saves the
// name and restarts to advertise it, so the overlay closes soon after.
function DeviceNameTitle({ canRename }: { canRename: boolean }) {
    const { device, sendEncrypted } = useContext(BLEContext)!;
    const [editing, setEditing] = useState(false);
    const [name, setName] = useState(device?.name ?? "");
    const [state, setState] = useState<"idle" | "saving" | "restarting">("idle");
    const [error, setError] = useState<string | null>(null);

    const trimmed = name.trim();

    const startEditing = () => {
        setName(device?.name ?? "");
        setError(null);
        setEditing(true);
    };

    const save = async () => {
        // Nothing to send for an empty or unchanged name
        if (trimmed.length === 0 || trimmed === device?.name) {
            setEditing(false);
            return;
        }
        setState("saving");
        setError(null);
        try {
            await sendEncrypted(createRenamePacket(trimmed));
            setState("restarting");
        } catch (e) {
            setError(e instanceof Error ? e.message : String(e));
            setState("idle");
        }
    };

    return (
        <div className="mb-4 pr-6">
            <div className="flex items-center gap-2 min-w-0">
                <Typography variant="h4" className="text-dust font-header normal-case font-semibold shrink-0">Settings - </Typography>
                {editing ? (
                    <input
                        type="text"
                        value={name}
                        maxLength={MAX_NAME_LENGTH}
                        disabled={state !== "idle"}
                        autoFocus
                        aria-label="Device name"
                        onChange={(e) => setName(e.target.value)}
                        onKeyDown={(e) => {
                            if (e.key === "Enter") void save();
                            if (e.key === "Escape") { e.stopPropagation(); setEditing(false); }
                        }}
                        onBlur={() => { if (state === "idle") setEditing(false); }}
                        className="min-w-0 flex-1 bg-ink text-text text-2xl font-header font-semibold border-b-2 border-primary px-1 focus:outline-none disabled:opacity-60"
                    />
                ) : (
                    <Typography variant="h4" className="text-text font-header normal-case font-semibold truncate">{device?.name ?? ""}</Typography>
                )}
                {state === "saving" && <Spinner className="h-5 w-5 shrink-0" />}
                {!editing && canRename && (
                    <button
                        onClick={startEditing}
                        title="Rename"
                        aria-label="Rename device"
                        className="text-dust hover:text-text shrink-0 p-1"
                    >
                        <PencilIcon className="h-5 w-5" />
                    </button>
                )}
            </div>
            {editing && state === "idle" && (
                <Typography className="text-dust text-xs font-body mt-1">Enter to save, Esc to cancel. The ToothPaste restarts with the new name</Typography>
            )}
            {state === "restarting" && (
                <Typography className="text-dust text-xs font-body mt-1">Saved. The ToothPaste is restarting with its new name</Typography>
            )}
            {error && (
                <Typography className="text-orange text-sm font-body mt-1" role="alert">{error}</Typography>
            )}
        </div>
    );
}

// One setting: a control picked from its type, saved to the device on change
function SettingRow({ setting }: { setting: DeviceSetting }) {
    const { setValue } = useSettings();
    const { descriptor } = setting;
    const [draft, setDraft] = useState(setting.value);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [confirming, setConfirming] = useState(false); // ACTION waiting for "Are you sure?"
    const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

    // Follow the device's value (e.g. after a refused change)
    useEffect(() => { setDraft(setting.value); }, [setting.value]);
    useEffect(() => () => { if (timerRef.current) clearTimeout(timerRef.current); }, []);

    const save = async (value: number) => {
        setSaving(true);
        setError(null);
        try {
            await setValue(descriptor.id, value);
        } catch (e) {
            setError(e instanceof Error ? e.message : String(e));
            setDraft(setting.value);
        } finally {
            setSaving(false);
        }
    };

    // Sliders save once they stop moving
    const saveLater = (value: number) => {
        setDraft(value);
        if (timerRef.current) clearTimeout(timerRef.current);
        timerRef.current = setTimeout(() => { void save(value); }, SLIDER_SAVE_DELAY_MS);
    };

    let control;
    if (descriptor.type === SettingDescriptor_Type.ACTION) {
        // A button that runs the action (value 1); destructive ones ask first
        const run = () => { setConfirming(false); void save(1); };
        const buttonClass = "border-none normal-case font-header px-3 py-1.5 shrink-0 disabled:opacity-60";
        control = confirming ? (
            <div className="flex items-center gap-2 shrink-0">
                <Typography className="text-orange font-body text-sm">Are you sure?</Typography>
                <Button onClick={() => setConfirming(false)} className={`bg-ash text-text ${buttonClass}`}>
                    Cancel
                </Button>
                <Button onClick={run} disabled={saving} className={`bg-orange text-text ${buttonClass}`}>
                    {descriptor.label}
                </Button>
            </div>
        ) : (
            <Button
                onClick={() => { if (descriptor.confirm) setConfirming(true); else run(); }}
                disabled={saving}
                className={`${descriptor.confirm ? "bg-orange" : "bg-primary"} text-text ${buttonClass}`}
            >
                {descriptor.label}
            </Button>
        );
    }
    else if (descriptor.type === SettingDescriptor_Type.BOOL) {
        const on = draft !== 0;
        control = (
            <button
                role="switch"
                aria-checked={on}
                aria-label={descriptor.label}
                disabled={saving}
                onClick={() => { setDraft(on ? 0 : 1); void save(on ? 0 : 1); }}
                className={`relative h-6 w-11 shrink-0 rounded-full transition-colors disabled:opacity-60 ${on ? "bg-primary" : "bg-ash"}`}
            >
                <span className={`absolute top-0.5 h-5 w-5 rounded-full bg-text transition-all ${on ? "left-[1.375rem]" : "left-0.5"}`} />
            </button>
        );
    }
    else if (descriptor.type === SettingDescriptor_Type.ENUM) {
        control = (
            <select
                value={draft}
                disabled={saving}
                aria-label={descriptor.label}
                onChange={(e) => { const v = Number(e.target.value); setDraft(v); void save(v); }}
                className="bg-ink text-text border border-ash rounded-md px-2 py-1 font-body focus:outline-none focus:border-primary"
            >
                {descriptor.options.map((option, i) => (
                    <option key={i} value={i}>{option}</option>
                ))}
            </select>
        );
    }
    else {
        // Room for the longest value, so the slider keeps its size
        const valueWidth = Math.max(String(descriptor.min).length, String(descriptor.max).length) + descriptor.unit.length;
        control = (
            <div className="flex items-center gap-2 w-full sm:w-56">
                <input
                    type="range"
                    min={descriptor.min}
                    max={descriptor.max}
                    step={descriptor.step || 1}
                    value={draft}
                    aria-label={descriptor.label}
                    onChange={(e) => saveLater(Number(e.target.value))}
                    className="w-full accent-primary"
                />
                <Typography className="text-text font-body text-sm text-right shrink-0" style={{ width: `${valueWidth}ch` }}>
                    {draft}{descriptor.unit}
                </Typography>
            </div>
        );
    }

    return (
        <div className="py-8 border-b border-ash last:border-b-0">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 sm:gap-6 pr-6">
                <div className="min-w-0 flex flex-col gap-1">
                    <Typography className="text-text font-header font-semibold flex items-center gap-2">
                        {descriptor.label}
                        {saving && <Spinner className="h-4 w-4" />}
                    </Typography>
                    {descriptor.description && (
                        <Typography className="text-dust text-sm font-body">{descriptor.description}</Typography>
                    )}
                    {descriptor.restartRequired && (
                        <Typography className="text-dust text-xs font-body italic">
                            Takes effect after the device restarts (unplug it and plug it back in)
                        </Typography>
                    )}
                </div>
                {control}
            </div>
            {error && (
                <Typography className="text-orange text-sm font-body mt-1" role="alert">{error}</Typography>
            )}
        </div>
    );
}

// Heading with a thin line running to the right edge. The negative margins make the rows
// above and below reach the line, so they're centered between lines
function GroupHeading({ name }: { name: string }) {
    return (
        <div className="flex items-center gap-3 -my-2">
            <Typography className="text-dust font-header text-xs uppercase tracking-wider shrink-0">{name}</Typography>
            <div className="h-0.5 flex-1 rounded-full bg-ash" />
        </div>
    );
}

interface KeyBindingRowProps {
    label: string;
    description: string;
    keyName: string; // Current key, readable
    onPick: (code: string) => string | null; // Saves the key, or returns why it can't be used
}

// A key choice: click, then press the new key
function KeyBindingRow({ label, description, keyName, onPick }: KeyBindingRowProps) {
    const [listening, setListening] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const handleKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
        if (!listening) return;
        e.preventDefault();
        e.stopPropagation();
        const refusal = e.code === "Escape" ? null : onPick(e.code); // Esc cancels
        setError(refusal);
        if (!refusal) setListening(false);
    };

    return (
        <div className="py-8 border-b border-ash last:border-b-0">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 sm:gap-6 pr-6">
                <div className="min-w-0 flex flex-col gap-1">
                    <Typography className="text-text font-header font-semibold">{label}</Typography>
                    <Typography className="text-dust text-sm font-body">
                        {description}
                    </Typography>
                </div>
                <button
                    aria-label={`${label}: ${keyName}. Click to change`}
                    onClick={(e) => { e.currentTarget.focus(); setError(null); setListening(true); }}
                    onKeyDown={handleKeyDown}
                    onBlur={() => { setListening(false); setError(null); }}
                    className={`shrink-0 min-w-36 rounded-md border px-3 py-1.5 bg-ink text-text font-body focus:outline-none ${listening ? "border-primary animate-pulse" : "border-ash hover:border-text"}`}
                >
                    {listening ? "Press a key..." : keyName}
                </button>
            </div>
            {error && (
                <Typography className="text-orange text-sm font-body mt-1" role="alert">{error}</Typography>
            )}
        </div>
    );
}

// Password for the data saved in this browser: shows it's on, or a form to turn it on
function PasswordProtection() {
    const [enabled, setEnabled] = useState(hasPasswordMode());
    const [editing, setEditing] = useState(false);
    const [password, setPassword] = useState("");
    const [confirmation, setConfirmation] = useState("");
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);

    // Close the form and forget what was typed
    const close = () => {
        setEditing(false);
        setPassword("");
        setConfirmation("");
        setError(null);
    };

    const save = async (e: FormEvent) => {
        e.preventDefault();
        if (password !== confirmation) {
            setError("The passwords don't match");
            return;
        }
        setSaving(true);
        setError(null);
        try {
            await enablePasswordProtection(password);
            setEnabled(true);
            close();
        } catch (err) {
            setError(`Couldn't set the password: ${getErrorMessage(err)}`);
        } finally {
            setSaving(false);
        }
    };

    const inputClass = "min-w-0 flex-1 rounded-md border border-ash bg-ink px-3 py-1.5 text-text font-body focus:border-primary focus:outline-none disabled:opacity-60";
    const buttonClass = "border-none normal-case font-header px-3 py-1.5 shrink-0 disabled:opacity-60";

    return (
        <div className="py-8 border-b border-ash last:border-b-0">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 sm:gap-6 pr-6">
                <div className="min-w-0 flex flex-col gap-1">
                    <Typography className="text-text font-header font-semibold">Password protection</Typography>
                    <Typography className="text-dust text-sm font-body">
                        {enabled
                            ? "Pairings and scripts saved in this browser are encrypted. The app asks for your password when it's reopened"
                            : "Encrypt the pairings and scripts saved in this browser with a password. The app asks for it when it's reopened"}
                    </Typography>
                </div>
                {enabled && <Typography className="text-primary font-body shrink-0" role="status">On</Typography>}
                {!enabled && !editing && (
                    <Button onClick={() => setEditing(true)} className={`bg-primary text-text self-start sm:self-auto ${buttonClass}`}>
                        Set password
                    </Button>
                )}
            </div>
            {editing && (
                <form onSubmit={(e) => { void save(e); }} className="mt-4 pr-6 flex flex-col gap-3">
                    <div className="flex flex-col sm:flex-row gap-3">
                        <input
                            type="password"
                            value={password}
                            placeholder="New password"
                            aria-label="New password"
                            autoComplete="new-password"
                            autoFocus
                            disabled={saving}
                            onChange={(e) => setPassword(e.target.value)}
                            className={inputClass}
                        />
                        <input
                            type="password"
                            value={confirmation}
                            placeholder="Repeat password"
                            aria-label="Repeat password"
                            autoComplete="new-password"
                            disabled={saving}
                            onChange={(e) => setConfirmation(e.target.value)}
                            className={inputClass}
                        />
                    </div>
                    <Typography className="text-orange text-sm font-body">
                        A forgotten password can't be recovered. You'd have to erase this browser's pairings and scripts
                    </Typography>
                    <div className="flex items-center justify-end gap-2">
                        {saving && <Spinner className="h-5 w-5" />}
                        <Button type="button" onClick={close} disabled={saving} className={`bg-ash text-text ${buttonClass}`}>
                            Cancel
                        </Button>
                        <Button type="submit" disabled={saving || !password.trim() || !confirmation} className={`bg-primary text-text ${buttonClass}`}>
                            Turn on
                        </Button>
                    </div>
                </form>
            )}
            {error && (
                <Typography className="text-orange text-sm font-body mt-1" role="alert">{error}</Typography>
            )}
        </div>
    );
}

// Live capture's keys, saved in this browser rather than on the device
function KeyBindings() {
    const composeKey = useComposeKey();
    const pauseKey = usePauseKey();
    return (
        <>
            <KeyBindingRow
                label="Compose key"
                description="Opens compose mode in Live Capture. A function key is no longer sent to the device; a modifier only counts when tapped by itself"
                keyName={composeKeyLabel(composeKey)}
                onPick={setComposeKey}
            />
            <KeyBindingRow
                label="Pause mouse key"
                description="Hold it to move your own cursor without moving the device's, or double-tap it to lock your cursor in the capture area. While the mouse is captured, the key isn't sent to the device by itself"
                keyName={pauseKeyLabel(pauseKey)}
                onPick={setPauseKey}
            />
        </>
    );
}

// Settings screen, built from the settings the connected device reports
const SettingsOverlay = ({ onChangeOverlay }: SettingsOverlayProps) => {
    const { device, status } = useContext(BLEContext)!;
    const { settings, loadState, error, reload } = useSettings();
    const isTouch = useIsTouch();

    // Close overlay if device disconnects
    useEffect(() => {
        if (!device) {
            onChangeOverlay(null);
        }
    }, [device, onChangeOverlay]);

    // Group settings in the order the device lists them; action buttons go last, below every group
    const groups: { name: string; items: DeviceSetting[] }[] = [];
    const actions = settings.filter((s) => s.descriptor.type === SettingDescriptor_Type.ACTION);
    for (const setting of settings) {
        if (setting.descriptor.type === SettingDescriptor_Type.ACTION) continue;
        const name = setting.descriptor.group || "General";
        let group = groups.find((g) => g.name === name);
        if (!group) {
            group = { name, items: [] };
            groups.push(group);
        }
        group.items.push(setting);
    }

    return (
        <div className="fixed inset-0 bg-ash/60 flex flex-col justify-center items-center z-[9999]" onClick={() => onChangeOverlay(null)}>
            <div className="bg-ink p-6 md:p-8 rounded-lg w-11/12 max-w-3xl max-h-[90vh] flex flex-col shadow-lg relative" onClick={(e) => e.stopPropagation()}>
                {/* Close Button*/}
                <button
                    onClick={() => onChangeOverlay(null)}
                    className="absolute top-2.5 right-2.5 bg-transparent border-0 text-2xl cursor-pointer text-text"
                >
                ×
                </button>

                {/* Renaming works on every firmware, with or without settings */}
                <DeviceNameTitle canRename={status === ConnectionStatus.ready} />

                <div className="overflow-y-auto pr-4 -mr-4 [scrollbar-color:theme(colors.graphite)_transparent]">
                    {loadState === "loading" && (
                        <div className="flex justify-center py-8"><Spinner className="h-8 w-8" /></div>
                    )}

                    {loadState === "idle" && (
                        <Typography className="text-dust font-body py-4">
                            Connect and pair a device to change its settings.
                        </Typography>
                    )}

                    {loadState === "unsupported" && (
                        <Typography className="text-dust font-body py-4">
                            This device's firmware has no settings, or didn't answer. Settings need firmware 0.11.0 or later.
                        </Typography>
                    )}

                    {loadState === "error" && (
                        <div className="flex flex-col items-start gap-2 py-4">
                            <div className="flex items-start gap-2">
                                <ExclamationTriangleIcon className="h-6 w-6 text-orange shrink-0" />
                                <Typography className="text-orange font-body">Couldn't load settings: {error}</Typography>
                            </div>
                            <Button onClick={() => { void reload(); }} className="bg-primary text-text normal-case font-header p-2 flex items-center">
                                <ArrowPathIcon className="h-4 w-4 mr-1" />
                                Try again
                            </Button>
                        </div>
                    )}

                    {loadState === "ready" && groups.map((group) => (
                        <div key={group.name} className="first:pt-2">
                            <GroupHeading name={group.name} />
                            {group.items.map((setting) => (
                                <SettingRow key={setting.descriptor.id} setting={setting} />
                            ))}
                        </div>
                    ))}

                    {/* The app's own settings, whatever the device supports; the keys need a real keyboard */}
                    <div className={loadState === "ready" ? "first:pt-2" : "mt-8"}>
                        <GroupHeading name="This browser" />
                        {!isTouch && <KeyBindings />}
                        <PasswordProtection />
                    </div>

                    {loadState === "ready" && actions.length > 0 && (
                        <div className="border-t border-ash">
                            {actions.map((setting) => (
                                <SettingRow key={setting.descriptor.id} setting={setting} />
                            ))}
                        </div>
                    )}
                </div>
            </div>
        </div>
    );
};

export default SettingsOverlay;
