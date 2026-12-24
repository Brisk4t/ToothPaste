// ESP-Mosaico screen bridge: feeds the firmware's state to components/mosaicoUI and runs
// its buttons (pair, retype key, cancel) on a task of their own.
#include "sdkconfig.h"
#if CONFIG_TOOTHPASTE_MOSAICO

#include <stdio.h>
#include <string>
#include <string.h>
#include "freertos/FreeRTOS.h"
#include "freertos/queue.h"
#include "freertos/task.h"
#include "esp_log.h"

#include "ble.h"
#include "espHID.h"
#include "main.h"
#include "settings.h"
#include "tp_screen.h"

static const char* TAG = "SCREEN";

static SecureSession* session = nullptr;
static QueueHandle_t actionQueue = nullptr;
static std::string deviceName; // read once: renaming restarts the device

// Last code seen, kept while the code-pairing state is briefly locked
static char lastCode[7] = {0};
static uint32_t lastCodeSecondsLeft = 0;
static bool lastCodeActive = false;

// Settings shown on the screen, in row order
static const SettingId SCREEN_SETTINGS[TP_UI_SETTING_COUNT] = {
    SETTING_UNSECURED_MODE,
    SETTING_USB_POLL_RATE,
    SETTING_MOUSE_SENSITIVITY,
    SETTING_ALLOW_TAKEOVER,
};

// Name of a setting, as the web app shows it
static void settingName(char* out, size_t len, SettingId id)
{
    const SettingDef* def = settingsFind(id);
    snprintf(out, len, "%s", def != nullptr ? def->label : "-");
}

// Label of a setting's current value, e.g. "1000 Hz" or "100%"
static void settingText(char* out, size_t len, SettingId id)
{
    const SettingDef* def = settingsFind(id);
    const int32_t value = settingsGet(id);
    if (def == nullptr) {
        snprintf(out, len, "-");
    }
    else if (def->type == SettingType::ENUM && value >= 0 && (size_t)value < settingsOptionCount(def)) {
        snprintf(out, len, "%s", def->options[value]);
    }
    else if (def->type == SettingType::BOOL) {
        snprintf(out, len, "%s", value ? "On" : "Off");
    }
    else {
        snprintf(out, len, "%ld%s", (long)value, def->unit);
    }
}

// UI loop hook: snapshot the firmware state without blocking
static void readModel(tp_ui_model_t* out, void*)
{
    char code[7];
    uint32_t secondsLeft = 0;
    const int snapshot = codePairSnapshot(code, &secondsLeft);
    if (snapshot >= 0) {
        lastCodeActive = snapshot == 1;
        if (lastCodeActive) {
            memcpy(lastCode, code, sizeof(lastCode));
            lastCodeSecondsLeft = secondsLeft;
        }
    }

    switch (stateManager->getState()) {
    case READY:
        out->status = TP_UI_READY;
        break;
    case UNPAIRED:
        out->status = TP_UI_CONNECTED;
        break;
    case PAIRING:
        out->status = TP_UI_PAIRING;
        break;
    default:
        out->status = TP_UI_DISCONNECTED;
        break;
    }
    if (lastCodeActive) {
        out->status = TP_UI_CODE;
        memcpy(out->code, lastCode, sizeof(out->code));
        out->code_seconds_left = lastCodeSecondsLeft;
    }

    // Stay lit while pairing
    if (out->status == TP_UI_PAIRING || out->status == TP_UI_CODE) {
        tp_screen_wake();
    }

    snprintf(out->device_name, sizeof(out->device_name), "%s", deviceName.c_str());
    settingName(out->code_pairing_name, sizeof(out->code_pairing_name), SETTING_UNSECURED_MODE);
    for (size_t i = 0; i < TP_UI_SETTING_COUNT; i++) {
        settingName(out->settings[i].name, sizeof(out->settings[i].name), SCREEN_SETTINGS[i]);
        settingText(out->settings[i].value, sizeof(out->settings[i].value), SCREEN_SETTINGS[i]);
    }
}

// UI loop hook: hand the button to the action task, never block here
static void onAction(tp_ui_action_t action, void*)
{
    if (xQueueSend(actionQueue, &action, 0) != pdTRUE) {
        ESP_LOGW(TAG, "Screen action dropped");
    }
}

// Runs screen buttons, the same way the AI button does
static void actionTask(void*)
{
    tp_ui_action_t action;
    while (true) {
        if (xQueueReceive(actionQueue, &action, portMAX_DELAY) != pdTRUE) {
            continue;
        }
        switch (action) {
        case TP_UI_ACTION_PAIR:
            // Same as holding the AI button for 10 s
            if (stateManager->getState() != PAIRING) {
                session->enterPairingMode();
            }
            break;
        case TP_UI_ACTION_RETYPE:
            // Same as a short press of the AI button
            if (stateManager->getState() == PAIRING && session->securePairingAvailable()) {
                sendString(session->base64pubKey, 45, true);
            }
            break;
        case TP_UI_ACTION_CANCEL:
            codePairCancel(session);
            session->cancelPairingMode();
            break;
        }
    }
}

void mosaicoScreenWake()
{
    tp_screen_wake();
}

void mosaicoScreenStart(SecureSession* sec)
{
    session = sec;
    if (!session->getDeviceName(deviceName) || deviceName.empty()) {
        deviceName = BLE_DEVICE_DEFAULT_NAME;
    }

    actionQueue = xQueueCreate(4, sizeof(tp_ui_action_t));
    if (actionQueue == nullptr || xTaskCreate(actionTask, "screen_actions", 4096, nullptr, 5, nullptr) != pdPASS) {
        ESP_LOGE(TAG, "Couldn't start the screen action task");
        return;
    }

    // Without a screen the firmware still works as a ToothPaste
    const tp_ui_hooks_t hooks = { .read_model = readModel, .on_action = onAction, .ctx = nullptr };
    if (tp_screen_start(&hooks) != ESP_OK) {
        ESP_LOGE(TAG, "Screen unavailable");
    }

}

#endif // CONFIG_TOOTHPASTE_MOSAICO
