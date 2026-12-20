#include "settings.h"

#include <esp_log.h>
#include <nvs.h>

static const char* TAG = "SETTINGS";
static const char* NVS_NAMESPACE = "settings";

static const SettingDef* registry = nullptr;
static size_t registryCount = 0;
static int32_t* values = nullptr; // current value per registry entry

size_t settingsOptionCount(const SettingDef* def)
{
    size_t n = 0;
    while (n < SETTING_MAX_OPTIONS && def->options[n] != nullptr) {
        n++;
    }
    return n;
}

// Is value allowed for this setting?
static bool isValid(const SettingDef* def, int32_t value)
{
    switch (def->type) {
        case SettingType::BOOL:
            return value == 0 || value == 1;
        case SettingType::INT:
            return value >= def->min && value <= def->max
                && (def->step <= 1 || (value - def->min) % def->step == 0);
        case SettingType::ENUM:
            return value >= 0 && (size_t)value < settingsOptionCount(def);
        case SettingType::ACTION:
            return value == 1; // run it
    }
    return false;
}

// Registry index of a setting id, or -1
static int indexOf(uint32_t id)
{
    for (size_t i = 0; i < registryCount; i++) {
        if (registry[i].id == id) {
            return (int)i;
        }
    }
    return -1;
}

void settingsInit(const SettingDef* defs, size_t count)
{
    registry = defs;
    registryCount = count;
    values = new int32_t[count];

    nvs_handle_t handle;
    bool haveNvs = (nvs_open(NVS_NAMESPACE, NVS_READONLY, &handle) == ESP_OK); // missing until the first save

    // Stored value if present and still valid, else the default
    for (size_t i = 0; i < count; i++) {
        const SettingDef* def = &defs[i];
        if (def->type == SettingType::ACTION) {
            values[i] = 0; // actions only run when the web app asks
            continue;
        }
        int32_t stored = def->defaultValue;
        if (haveNvs && nvs_get_i32(handle, def->key, &stored) == ESP_OK && isValid(def, stored)) {
            values[i] = stored;
        }
        else {
            values[i] = def->defaultValue;
        }
        if (def->apply != nullptr) {
            def->apply(values[i]);
        }
        ESP_LOGI(TAG, "%s = %ld", def->key, (long)values[i]);
    }

    if (haveNvs) {
        nvs_close(handle);
    }
}

size_t settingsCount()
{
    return registryCount;
}

const SettingDef* settingsAt(size_t index)
{
    return (index < registryCount) ? &registry[index] : nullptr;
}

const SettingDef* settingsFind(uint32_t id)
{
    int i = indexOf(id);
    return (i >= 0) ? &registry[i] : nullptr;
}

int32_t settingsGet(uint32_t id)
{
    int i = indexOf(id);
    if (i < 0 || values == nullptr) {
        return 0;
    }
    return values[i];
}

SettingsStatus settingsSet(uint32_t id, int32_t value)
{
    int i = indexOf(id);
    if (i < 0) {
        return SettingsStatus::UNKNOWN_SETTING;
    }
    const SettingDef* def = &registry[i];
    if (!isValid(def, value)) {
        return SettingsStatus::INVALID_VALUE;
    }

    // Actions run and keep nothing
    if (def->type == SettingType::ACTION) {
        ESP_LOGI(TAG, "Running %s", def->key);
        if (def->apply != nullptr) {
            def->apply(value);
        }
        return SettingsStatus::OK;
    }

    // Persist first so the in-memory value never claims something NVS doesn't hold
    nvs_handle_t handle;
    esp_err_t err = nvs_open(NVS_NAMESPACE, NVS_READWRITE, &handle);
    if (err == ESP_OK) {
        err = nvs_set_i32(handle, def->key, value);
        if (err == ESP_OK) {
            err = nvs_commit(handle);
        }
        nvs_close(handle);
    }
    if (err != ESP_OK) {
        ESP_LOGE(TAG, "Saving %s failed: %s", def->key, esp_err_to_name(err));
        return SettingsStatus::STORAGE_ERROR;
    }

    values[i] = value;
    ESP_LOGI(TAG, "%s set to %ld", def->key, (long)value);

    // Restart-required settings are only read at boot
    if (def->apply != nullptr && !(def->flags & SETTING_RESTART_REQUIRED)) {
        def->apply(value);
    }
    return SettingsStatus::OK;
}
