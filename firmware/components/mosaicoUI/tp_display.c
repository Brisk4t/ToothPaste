// SPDX-License-Identifier: Apache-2.0
// Display and touch setup for GSP on the ESP-Mosaico, from the mosaico-tools hello_world template.

#include "tp_screen.h"

#include "bsp/esp_mosaico.h"
#include "esp_check.h"
#include "esp_log.h"
#include "mosaico_recovery_contract.h"
#include "nvs.h"
#include "nvs_flash.h"
#include "sdkconfig.h"

static const char *TAG = "tp_display";

// Vibe Mode's brightness setting (docs/vibe-settings.md in esp-mosaico-vibe): a panel
// percentage stored in sysmeta, read-only here; missing or out-of-range values use 80
#define VIBE_PREFS_NAMESPACE "vibe_prefs"
#define VIBE_BRIGHTNESS_KEY "brightness"
#define VIBE_BRIGHTNESS_MIN 20
#define VIBE_BRIGHTNESS_MAX 100
#define VIBE_BRIGHTNESS_DEFAULT 80

// Read the brightness chosen in Vibe Mode's settings, falling back to its default
static int vibe_brightness_percent(void)
{
    uint32_t value = VIBE_BRIGHTNESS_DEFAULT;
    esp_err_t err = nvs_flash_init_partition(MOSAICO_SYSMETA_PARTITION);
    nvs_handle_t handle;
    if (err == ESP_OK) {
        err = nvs_open_from_partition(MOSAICO_SYSMETA_PARTITION, VIBE_PREFS_NAMESPACE,
                                      NVS_READONLY, &handle);
    }
    if (err == ESP_OK) {
        err = nvs_get_u32(handle, VIBE_BRIGHTNESS_KEY, &value);
        nvs_close(handle);
    }
    if (err != ESP_OK || value < VIBE_BRIGHTNESS_MIN || value > VIBE_BRIGHTNESS_MAX) {
        if (err != ESP_ERR_NVS_NOT_FOUND && err != ESP_OK) {
            ESP_LOGW(TAG, "Vibe brightness unreadable (%s); using %d%%",
                     esp_err_to_name(err), VIBE_BRIGHTNESS_DEFAULT);
        }
        value = VIBE_BRIGHTNESS_DEFAULT;
    }
    return (int)value;
}

static esp_err_t board_display_init(esp_display_present_target_config_t *out_target)
{
    ESP_RETURN_ON_FALSE(out_target != NULL, ESP_ERR_INVALID_ARG, TAG,
                        "present target is null");

    const bsp_display_config_t config = BSP_DISPLAY_DEFAULT_CONFIG();
    esp_lcd_panel_handle_t panel = NULL;
    ESP_RETURN_ON_ERROR(bsp_display_new(&config, &panel), TAG,
                        "initialize CO5300");
    ESP_RETURN_ON_FALSE(panel != NULL && bsp_display_get_panel_io() != NULL,
                        ESP_ERR_INVALID_STATE, TAG, "panel/io missing");

    // Use the brightness set in Vibe Mode; a failure leaves the panel's current level
    const esp_err_t brightness_err = bsp_display_brightness_set(vibe_brightness_percent());
    if (brightness_err != ESP_OK) {
        ESP_LOGW(TAG, "set brightness failed (%s)", esp_err_to_name(brightness_err));
    }

    *out_target = (esp_display_present_target_config_t) {
        .hw = {
            .panel = panel,
            .io = bsp_display_get_panel_io(),
            .panel_type = ESP_DISPLAY_PRESENT_PANEL_IO,
            .input_pixel_format = ESP_DISPLAY_PRESENT_PIXEL_FORMAT_RGB565,
            .rotation = ESP_DISPLAY_PRESENT_ROTATE_0,
            .swap_bytes = true,
#if CONFIG_BSP_CO5300_ENABLE_TE
            .te_enabled = true,
            .te_sync = {
                .gpio_num = BSP_LCD_TE,
                .bus_freq_hz = BSP_LCD_PIXEL_CLOCK_HZ,
                .data_lines = BSP_LCD_DATA_WIDTH,
            },
#endif
        },
        .fb = {
            .mode = ESP_DISPLAY_PRESENT_MODE_AUTO,
        },
    };
    const char *te_mode = "off";
    int te_gpio = -1;
#if CONFIG_BSP_CO5300_ENABLE_TE
    te_mode = "on";
    te_gpio = BSP_LCD_TE;
#endif
    ESP_LOGI(TAG, "GSP present target %dx%d RGB565 TE=%s GPIO=%d",
             BSP_LCD_H_RES, BSP_LCD_V_RES, te_mode, te_gpio);
    return ESP_OK;
}

static esp_err_t board_touch_init(esp_lcd_touch_handle_t *out_touch)
{
    ESP_RETURN_ON_FALSE(out_touch != NULL, ESP_ERR_INVALID_ARG, TAG,
                        "touch output is null");
    const esp_err_t err = bsp_touch_new(BSP_LCD_ROTATION_DEFAULT, out_touch);
    if (err != ESP_OK) {
        ESP_LOGW(TAG, "touch unavailable (%s); continuing without it",
                 esp_err_to_name(err));
        *out_touch = NULL;
        return ESP_OK;
    }
    return ESP_OK;
}

esp_err_t tp_display_init(esp_gsp_esp_lcd_config_t *out_config)
{
    ESP_RETURN_ON_FALSE(out_config != NULL, ESP_ERR_INVALID_ARG, TAG, "output is null");
    esp_gsp_esp_lcd_config_t config = ESP_GSP_ESP_LCD_CONFIG_INIT();
    /* CO5300 QSPI requires both the X origin and width in multiples of 4 pixels.
     * GSP defaults to no expansion; the BSP rounder only covers LVGL. */
    config.render_alignment = (esp_display_present_render_alignment_t) {
        .x_pixels = 4,
        .width_pixels = 4,
    };
    ESP_RETURN_ON_ERROR(board_display_init(&config.display), TAG, "display initialization");
    ESP_RETURN_ON_ERROR(board_touch_init(&config.touch), TAG, "touch initialization");
    *out_config = config;
    return ESP_OK;
}
