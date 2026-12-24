import { useEffect, useState } from 'react';
import type { CSSProperties } from 'react';
import CompareSlider from './CompareSlider';
import type { CompareImage } from './CompareSlider';
import { slideStyle } from './slideStyle';

interface SectionProps {
    currentSlide: number;
    getSectionOpacity: (index: number) => number;
}

interface Step {
    word: string;
    color: string;
    line: string;
    ratio: number;
    left: CompareImage;
    right: CompareImage;
}

const STEPS: Step[] = [
    {
        word: 'Plug In.',
        color: 'text-secondary',
        line: 'Any computer sees a normal USB keyboard. No drivers.',
        ratio: 4 / 3,
        left: {
            src: '/about-plugin-v2.jpg',
            alt: 'ToothPaste V2.0 cover, with USB-A and USB-C boards labelled by hand',
            label: 'ToothPaste V2',
        },
        right: {
            src: '/about-plugin-mosaico.jpg',
            alt: 'ToothPaste Mosaico cover, showing the version with a screen',
            label: 'Mosaico',
        },
    },
    {
        word: 'Pair.',
        color: 'text-orange',
        line: 'A quick six-letter code, or a full key for tighter security.',
        ratio: 4 / 3,
        left: {
            src: '/about-pair-code.png',
            alt: 'Pairing dialog asking for a six-letter code',
            label: 'Six-letter code',
        },
        right: {
            src: '/about-pair-key.png',
            alt: 'Secure pairing dialog asking for the pairing key the device types',
            label: 'Secure key',
        },
    },
    {
        word: 'Paste.',
        color: 'text-primary',
        line: 'Type it live, or let a script do it.',
        ratio: 2551 / 1266,
        left: {
            src: '/about-paste-live.jpg',
            alt: 'Live Capture with video input, controlling a Linux desktop',
            label: 'Live Capture',
        },
        right: {
            src: '/about-paste-duckyscript.png',
            alt: 'The Duckyscript editor in the web app',
            label: 'Duckyscript',
        },
    },
];

const DIVIDER_START = 50;

// Landscape width of the comparison: the largest 4:3 frame that fits in the panel, the same for every step.
const PANEL_STYLE = {
    '--compare':
        'min(80rem, (100cqh - 2 * var(--pad) - 2.75rem) * 4 / 3, 100cqw - var(--steps) - 3 * var(--pad))',
} as CSSProperties;

// One step: its word and a line of text, on black when selected.
function StepButton({ step, selected, onSelect }: { step: Step; selected: boolean; onSelect: () => void }) {
    return (
        <button
            type="button"
            aria-pressed={selected}
            onClick={onSelect}
            className={`group flex w-full flex-1 flex-col items-start justify-center gap-2 rounded-xl px-2 py-2 text-left font-body focus-visible:outline focus-visible:outline-2 focus-visible:outline-text lg:gap-3.5 lg:px-4 [@media(max-height:700px)]:gap-1 [@media(max-height:700px)]:py-1 [@media(max-height:600px)]:py-0.5 ${
                selected ? 'bg-background' : ''
            }`}
        >
            <span
                className={`text-4xl font-light italic leading-tight underline decoration-2 underline-offset-[6px] group-hover:decoration-current lg:text-[3.5rem] 2xl:text-7xl lg:decoration-[3px] lg:underline-offset-8 [@media(max-height:700px)]:text-2xl [@media(max-height:700px)]:lg:text-4xl ${step.color} ${
                    selected ? 'decoration-current' : 'decoration-transparent'
                }`}
            >
                {step.word}
            </span>
            <span
                className={`text-balance text-lg leading-normal lg:text-xl 2xl:text-2xl [@media(max-height:700px)]:text-sm [@media(max-height:700px)]:lg:text-lg ${
                    selected ? 'text-text' : 'text-dust [@media(max-width:1023px)_and_(max-height:600px)]:hidden'
                }`}
            >
                {step.line}
            </span>
        </button>
    );
}

// The About page's second slide: three steps, each with two pictures to compare.
export default function WhySection({ getSectionOpacity }: SectionProps) {
    const [selected, setSelected] = useState(0);
    const [position, setPosition] = useState(DIVIDER_START);
    const step = STEPS[selected];

    // Load every step's pictures up front.
    useEffect(() => {
        for (const { left, right } of STEPS) {
            new Image().src = left.src;
            new Image().src = right.src;
        }
    }, []);

    // Shows a step with its divider back in the middle.
    function selectStep(index: number) {
        setSelected(index);
        setPosition(DIVIDER_START);
    }

    return (
        <section
            className="absolute inset-0 z-10 overflow-hidden p-4 lg:p-8 [@media(max-height:700px)]:p-3"
            style={slideStyle(getSectionOpacity(1))}
        >
            <div className="flex h-full w-full items-center justify-center [container-type:size]">
                <div
                    className="flex h-full w-full flex-col-reverse gap-3 rounded-xl bg-ink p-[--pad] [--pad:1rem] [--steps:15rem] landscape:h-auto landscape:w-auto landscape:flex-row landscape:gap-[--pad] landscape:lg:[--pad:2.5rem] landscape:lg:[--steps:20.5rem] landscape:2xl:[--steps:24rem] [@media(max-height:700px)]:landscape:lg:[--pad:1.5rem]"
                    style={PANEL_STYLE}
                >
                    {/* Steps */}
                    <div className="flex flex-shrink-0 flex-col divide-y divide-graphite landscape:w-[--steps]">
                        {STEPS.map((item, index) => (
                            <div
                                key={item.word}
                                className="flex flex-col py-1 first:pt-0 last:pb-0 landscape:flex-1 lg:py-2 [@media(max-height:600px)]:py-0.5"
                            >
                                <StepButton
                                    step={item}
                                    selected={index === selected}
                                    onSelect={() => selectStep(index)}
                                />
                            </div>
                        ))}
                    </div>

                    {/* Comparison */}
                    <div className="flex min-h-0 min-w-0 flex-1 items-center justify-center [container-type:size] landscape:h-[calc(var(--compare)*0.75+2.75rem)] landscape:w-[--compare] landscape:flex-none">
                        <CompareSlider
                            key={step.word}
                            left={step.left}
                            right={step.right}
                            ratio={step.ratio}
                            position={position}
                            onPositionChange={setPosition}
                        />
                    </div>
                </div>
            </div>
        </section>
    );
}
