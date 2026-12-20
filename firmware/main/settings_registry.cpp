// The list of ToothPaste settings. Adding one: give it a new SettingId in
// components/settings/settings.h and an entry here; the web app picks it up
// from the device after connecting.

#include "settings_registry.h"

#include "settings.h"
#include "ble.h"
#include "espHID.h"
#include "NeoPixelRMT.h"

#ifdef CONFIG_TOOTHPASTE_UNSECURED_MODE
#define UNSECURED_MODE_DEFAULT 1
#else
#define UNSECURED_MODE_DEFAULT 0
#endif

// USB polling interval per option of SETTING_USB_POLL_RATE (ms)
static const uint8_t USB_POLL_INTERVALS_MS[] = {1, 2, 4, 8};

// Clients read the pairing mode from DeviceInfo, so keep it current
static void applyUnsecuredMode(int32_t)
{
    updateDeviceInfo();
}

static void applyLedBrightness(int32_t value)
{
    led.setBrightness((uint8_t)value);
}

static void applyUsbPollRate(int32_t value)
{
    setUsbPollInterval(USB_POLL_INTERVALS_MS[value]);
}

static const SettingDef SETTINGS[] = {
    {
        .id = SETTING_UNSECURED_MODE,
        .key = "unsecured",
        .label = "Unsecured mode",
        .description = "Pair by typing a one-time code the device types, no button hold",
        .group = "Security",
        .unit = "",
        .type = SettingType::BOOL,
        .min = 0, .max = 1, .step = 1,
        .options = {},
        .defaultValue = UNSECURED_MODE_DEFAULT,
        .flags = 0,
        .apply = applyUnsecuredMode,
    },
    {
        .id = SETTING_LED_BRIGHTNESS,
        .key = "led_bright",
        .label = "LED brightness",
        .description = "0 turns the LED off",
        .group = "Device",
        .unit = "%",
        .type = SettingType::INT,
        .min = 0, .max = 100, .step = 5,
        .options = {},
        .defaultValue = 100,
        .flags = 0,
        .apply = applyLedBrightness,
    },
    {
        .id = SETTING_USB_POLL_RATE,
        .key = "usb_poll",
        .label = "USB polling rate",
        .description = "How often the computer reads input. Lower it if keys get dropped",
        .group = "USB",
        .unit = "",
        .type = SettingType::ENUM,
        .min = 0, .max = 0, .step = 1,
        .options = {"1000 Hz", "500 Hz", "250 Hz", "125 Hz", nullptr},
        .defaultValue = 0,
        .flags = SETTING_RESTART_REQUIRED,
        .apply = applyUsbPollRate,
    },
    {
        .id = SETTING_MOUSE_SENSITIVITY,
        .key = "mouse_sens",
        .label = "Mouse sensitivity",
        .description = "Cursor speed for the web app's mouse and touchpad",
        .group = "Mouse",
        .unit = "%",
        .type = SettingType::INT,
        .min = 25, .max = 400, .step = 5,
        .options = {},
        .defaultValue = 100,
        .flags = SETTING_APPLIED_BY_WEB,
        .apply = nullptr,
    },
    {
        .id = SETTING_ALLOW_TAKEOVER,
        .key = "takeover",
        .label = "Allow takeover",
        .description = "Stay visible while connected so another paired device can take over",
        .group = "Connection",
        .unit = "",
        .type = SettingType::BOOL,
        .min = 0, .max = 1, .step = 1,
        .options = {},
        .defaultValue = 0,
        .flags = 0,
        .apply = applyAllowTakeover,
    },
};

void settingsSetup()
{
    settingsInit(SETTINGS, sizeof(SETTINGS) / sizeof(SETTINGS[0]));
}
