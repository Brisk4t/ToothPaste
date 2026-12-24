import type { CSSProperties } from 'react';

// Fades a slide in or out, and hides it from the mouse and keyboard while it isn't showing.
export function slideStyle(opacity: number): CSSProperties {
    const showing = opacity > 0.5;

    return {
        opacity,
        visibility: showing ? 'visible' : 'hidden',
        transition: 'opacity 0.3s ease-in-out, visibility 0.3s',
        pointerEvents: showing ? 'auto' : 'none',
    };
}
