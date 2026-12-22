import { useSyncExternalStore } from 'react';
import { TOUCH_QUERY } from '../styles/inputMode';

// Re-render when the primary pointer changes (e.g. a 2-in-1 switching to tablet mode)
function subscribe(onChange: () => void) {
  const query = window.matchMedia(TOUCH_QUERY);
  query.addEventListener('change', onChange);
  return () => query.removeEventListener('change', onChange);
}

// True when the device is mainly used by touch, whatever the window size
export const useIsTouch = () => useSyncExternalStore(subscribe, () => window.matchMedia(TOUCH_QUERY).matches);
