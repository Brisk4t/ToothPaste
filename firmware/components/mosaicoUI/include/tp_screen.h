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

// Open the UI bundle from ui_apps, start the display and attach the controller.
// On failure the firmware keeps running without a screen.
esp_err_t tp_screen_start(const tp_ui_hooks_t *hooks);

#ifdef __cplusplus
}
#endif
