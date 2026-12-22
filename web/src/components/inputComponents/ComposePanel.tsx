import React from "react";
import { Typography } from "@material-tailwind/react";
import { XMarkIcon } from "@heroicons/react/24/outline";
import { KEY_COMPOSER_BUTTONS } from "./sharedComponents";
import { composeKeyLabel } from "../../services/inputHandlers/composition";
import type { ComposeMode } from "../../services/inputHandlers/useComposeMode";

// Same names as the touch composer, e.g. "Ctrl" for "Control"
function keyLabel(key: string) {
    if (key === " ") return "Space";
    return KEY_COMPOSER_BUTTONS.find((b) => b.key === key)?.label ?? (key.length === 1 ? key.toUpperCase() : key);
}

// Desktop compose panel: the keys collected so far, with Clear and Send
export default function ComposePanel({ compose }: { compose: ComposeMode }) {
    const { keys, enterPending, composeKey, canSend } = compose;
    const isEmpty = keys.length === 0 && !enterPending;
    const buttonClass = "h-10 px-5 rounded-lg font-header text-sm font-medium transition-colors disabled:opacity-50 disabled:cursor-not-allowed";

    return (
        <div
            id="compose-panel"
            className="pointer-events-auto w-full max-w-xl max-h-full overflow-y-auto rounded-xl border-2 border-ash bg-ink p-4 flex flex-col gap-4 select-none"
            onMouseDown={(e) => e.preventDefault()} // Keep focus on the capture input
        >
            <div className="flex items-center justify-between">
                <Typography type="h6" className="font-header text-text">Compose</Typography>
                <button onClick={compose.toggle} title="Close without sending" aria-label="Close without sending" className="text-dust hover:text-text">
                    <XMarkIcon className="h-5 w-5" />
                </button>
            </div>

            {/* The combination so far; click a key to take it out */}
            <div className="flex flex-wrap items-center justify-center gap-2 min-h-10 text-text font-header" aria-live="polite">
                {isEmpty && <span className="text-dust text-sm text-center">Press the keys to combine, together or one at a time</span>}
                {keys.map((key, idx) => (
                    <React.Fragment key={key}>
                        {idx > 0 && <span className="text-dust">+</span>}
                        <button
                            onClick={() => compose.removeKey(key)}
                            title="Click to remove"
                            className="min-w-10 h-10 px-3 rounded-lg border border-ash bg-background hover:bg-white hover:text-ink transition-colors"
                        >
                            {keyLabel(key)}
                        </button>
                    </React.Fragment>
                ))}
                {/* An Enter that may still turn into "send" is shown faded */}
                {enterPending && !keys.includes("Enter") && (
                    <span className="opacity-40 flex items-center gap-2">
                        {keys.length > 0 && <span className="text-dust">+</span>}
                        <span className="h-10 px-3 flex items-center rounded-lg border border-dashed border-dust">Enter</span>
                    </span>
                )}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3">
                <span className="text-dust text-xs font-body">
                    {enterPending && keys.length > 0
                        ? "Press Enter again to send"
                        : `Enter twice quickly to send · ${composeKeyLabel(composeKey)} to close`}
                </span>
                <div className="flex gap-2 ml-auto">
                    <button onClick={compose.clear} disabled={isEmpty} className={`${buttonClass} bg-ash text-text enabled:hover:bg-white enabled:hover:text-ink`}>
                        Clear
                    </button>
                    <button onClick={compose.send} disabled={isEmpty || !canSend} className={`${buttonClass} bg-primary text-white`}>
                        Send
                    </button>
                </div>
            </div>
        </div>
    );
}
