import type { TouchEvent } from 'react';
import { ChevronUpDownIcon } from '@heroicons/react/24/outline';

export interface CompareImage {
    src: string;
    alt: string;
    label: string;
}

interface CompareSliderProps {
    left: CompareImage;
    right: CompareImage;
    ratio: number; // Frame width / height
    position: number; // Divider position, 0-100
    onPositionChange: (position: number) => void;
}

const IMAGE_CLASS = 'absolute inset-0 h-full w-full select-none object-contain';

// Keeps touches on the slider away from the About page's swipe listeners.
const stopTouch = (event: TouchEvent) => event.stopPropagation();

// Two images in one frame, with a draggable divider between them. Fills its parent, which must be a size container.
export default function CompareSlider({ left, right, ratio, position, onPositionChange }: CompareSliderProps) {
    return (
        <div
            className="flex flex-col gap-3"
            style={{ width: `min(100cqw, 80rem, (100cqh - 2.75rem) * ${ratio})` }}
        >
            <div
                className="group relative w-full overflow-hidden rounded-xl bg-background"
                style={{ aspectRatio: ratio }}
            >
                <img src={right.src} alt={right.alt} draggable={false} className={IMAGE_CLASS} />

                {/* Left image, cut off at the divider */}
                <div className="absolute inset-0 bg-background" style={{ clipPath: `inset(0 ${100 - position}% 0 0)` }}>
                    <img src={left.src} alt={left.alt} draggable={false} className={IMAGE_CLASS} />
                </div>

                {/* Divider and knob */}
                <div
                    className="pointer-events-none absolute inset-y-0 w-1 -translate-x-1/2 bg-text"
                    style={{ left: `${position}%` }}
                >
                    <div className="absolute left-1/2 top-1/2 flex h-10 w-10 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full bg-text text-ink ring-primary group-has-[:focus-visible]:ring-4 lg:h-12 lg:w-12">
                        <ChevronUpDownIcon className="h-7 w-7 rotate-90 stroke-2 lg:h-8 lg:w-8" aria-hidden="true" />
                    </div>
                </div>

                {/* Invisible range input that moves the divider */}
                <input
                    type="range"
                    min={0}
                    max={100}
                    step="any"
                    value={position}
                    onChange={(event) => onPositionChange(Number(event.target.value))}
                    onTouchStart={stopTouch}
                    onTouchMove={stopTouch}
                    onTouchEnd={stopTouch}
                    onTouchCancel={stopTouch}
                    aria-label={`Compare ${left.label} and ${right.label}`}
                    className="absolute inset-0 m-0 h-full w-full cursor-ew-resize touch-none appearance-none opacity-0 [&::-moz-range-thumb]:h-full [&::-moz-range-thumb]:w-px [&::-moz-range-thumb]:border-0 [&::-webkit-slider-thumb]:h-full [&::-webkit-slider-thumb]:w-px [&::-webkit-slider-thumb]:appearance-none"
                />
            </div>

            <div className="flex h-8 justify-between gap-4 font-body text-base text-dust lg:text-lg">
                <span>{left.label}</span>
                <span>{right.label}</span>
            </div>
        </div>
    );
}
