// Matches when the primary pointer is a finger (phones, tablets). Touchscreen laptops keep a
// mouse/trackpad as their primary pointer, so they don't match. Shared by the Tailwind
// `touch:` / `desktop:` variants and the useIsTouch hook so CSS and JS always agree.
export const TOUCH_QUERY = '(pointer: coarse)';
