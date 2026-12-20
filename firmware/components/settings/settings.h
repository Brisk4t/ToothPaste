// Persistent device settings: a registry of self-describing settings whose
// values live in the "settings" NVS namespace. The web app asks the device for
// the registry after connecting and builds its settings screen from it, so a
// new setting only needs an entry in main/settings_registry.cpp.

#ifndef SETTINGS_H
#define SETTINGS_H

#include <stddef.h>
#include <stdint.h>

// Stable setting ids: part of the BLE protocol, never reuse or renumber
enum SettingId : uint32_t {
    SETTING_UNSECURED_MODE    = 1,
    SETTING_LED_BRIGHTNESS    = 2,
    SETTING_USB_POLL_RATE     = 3,
    SETTING_MOUSE_SENSITIVITY = 4,
    SETTING_ALLOW_TAKEOVER    = 5,
    SETTING_FORGET_DEVICES    = 6,
};

enum class SettingType : uint8_t {
    BOOL, // 0 or 1
    INT,  // min..max in steps of step
    ENUM, // index into options
    ACTION, // a button: setting it to 1 runs apply(1); never stored, always reads 0
};

// Flags
static constexpr uint8_t SETTING_RESTART_REQUIRED = 0x01; // takes effect after a restart
static constexpr uint8_t SETTING_APPLIED_BY_WEB   = 0x02; // stored here, used by the web app
static constexpr uint8_t SETTING_CONFIRM          = 0x04; // the web app asks before changing it

static constexpr size_t SETTING_MAX_OPTIONS = 6;

struct SettingDef {
    SettingId id;
    const char* key;          // NVS key, at most 15 characters
    const char* label;
    const char* description;
    const char* group;
    const char* unit;
    SettingType type;
    int32_t min, max, step;   // INT only
    const char* options[SETTING_MAX_OPTIONS]; // ENUM labels, nullptr-terminated
    int32_t defaultValue;
    uint8_t flags;
    void (*apply)(int32_t value); // called at boot and on change (unless restart-required); may be null
};

enum class SettingsStatus : uint8_t {
    OK,
    UNKNOWN_SETTING,
    INVALID_VALUE,
    STORAGE_ERROR,
};

// Load every setting from NVS (falling back to its default) and apply it.
// Call once after nvs_flash_init(), before the hardware that reads settings starts.
void settingsInit(const SettingDef* defs, size_t count);

size_t settingsCount();
const SettingDef* settingsAt(size_t index);   // registry order
const SettingDef* settingsFind(uint32_t id);

// Current value; the default if the setting is unknown or not loaded yet
int32_t settingsGet(uint32_t id);

// Validate, persist and apply a new value
SettingsStatus settingsSet(uint32_t id, int32_t value);

// Number of options of an ENUM setting
size_t settingsOptionCount(const SettingDef* def);

#endif // SETTINGS_H
