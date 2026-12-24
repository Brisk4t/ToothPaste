// Vibe Mode's settings (docs/vibe-settings.md in esp-mosaico-vibe), stored in sysmeta
#include "tp_vibe_prefs.h"

#include "esp_log.h"
#include "mosaico_recovery_contract.h"
#include "nvs.h"
#include "nvs_flash.h"

static const char *TAG = "tp_vibe_prefs";

#define VIBE_PREFS_NAMESPACE "vibe_prefs"

#define BRIGHTNESS_KEY "brightness"
#define BRIGHTNESS_MIN 20
#define BRIGHTNESS_MAX 100
#define BRIGHTNESS_DEFAULT 80

#define TIMEOUT_KEY "timeout"
#define TIMEOUT_MAX_S 600
#define TIMEOUT_DEFAULT_S 60

// Read one setting; missing or out-of-range values give the fallback
static uint32_t read_pref(const char *key, uint32_t min, uint32_t max, uint32_t fallback)
{
    uint32_t value = fallback;
    esp_err_t err = nvs_flash_init_partition(MOSAICO_SYSMETA_PARTITION);
    nvs_handle_t handle;
    if (err == ESP_OK) {
        err = nvs_open_from_partition(MOSAICO_SYSMETA_PARTITION, VIBE_PREFS_NAMESPACE,
                                      NVS_READONLY, &handle);
    }
    if (err == ESP_OK) {
        err = nvs_get_u32(handle, key, &value);
        nvs_close(handle);
    }

    if (err != ESP_OK && err != ESP_ERR_NVS_NOT_FOUND) {
        ESP_LOGW(TAG, "%s unreadable (%s); using %u", key, esp_err_to_name(err), (unsigned)fallback);
    }
    return err == ESP_OK && value >= min && value <= max ? value : fallback;
}

int tp_vibe_brightness_percent(void)
{
    return (int)read_pref(BRIGHTNESS_KEY, BRIGHTNESS_MIN, BRIGHTNESS_MAX, BRIGHTNESS_DEFAULT);
}

uint32_t tp_vibe_screen_timeout_s(void)
{
    return read_pref(TIMEOUT_KEY, 0, TIMEOUT_MAX_S, TIMEOUT_DEFAULT_S);
}
