// Starts the ESP-Mosaico screen (device only): display, GSP scene and controller.
#pragma once

#include "esp_err.h"
#include "esp_gsp_esp_lcd.h"
#include "tp_ui.h"

#ifdef __cplusplus
extern "C" {
#endif

// Bring up the BSP display and touch for GSP; used by tp_screen_start()
esp_err_t tp_display_init(esp_gsp_esp_lcd_config_t *out_config);

// Dim the screen after Vibe Mode's screen timeout; used by tp_screen_start()
esp_err_t tp_power_start(esp_gsp_handle_t ui);

// Light the screen and restart its timeout. Callable from any task.
void tp_screen_wake(void);

// Open the UI bundle from ui_apps, start the display and attach the controller.
// On failure the firmware keeps running without a screen.
esp_err_t tp_screen_start(const tp_ui_hooks_t *hooks);

#ifdef __cplusplus
}
#endif
