// Read-only access to the settings the user picked in Vibe Mode
#pragma once

#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

// Panel brightness in percent (20-100)
int tp_vibe_brightness_percent(void);

// Seconds without use before the screen dims; 0 keeps it on
uint32_t tp_vibe_screen_timeout_s(void);

#ifdef __cplusplus
}
#endif
