//Framework libraries
#include <nvs_flash.h>

// ClipBoard libraries
#include "esp_log.h"
#include "log_config.h"
#include "espHID.h"
#include "main.h"
#include "ble.h"
#include "settings_registry.h"

//#define ATCA_NO_POLL
static const char* TAG = "MAIN";

SecureSession sec; // Global Secure Session

extern "C" void app_main() {
    // NVS holds pairings, settings and the device name; a full or outdated partition is wiped
    esp_err_t nvsStatus = nvs_flash_init();
    if (nvsStatus == ESP_ERR_NVS_NO_FREE_PAGES || nvsStatus == ESP_ERR_NVS_NEW_VERSION_FOUND) {
        nvs_flash_erase();
        nvsStatus = nvs_flash_init();
    }
    ESP_LOGI(TAG, "NVS Activation Status %x", nvsStatus);

    configure_log_levels();

    // Load saved settings before the hardware that uses them starts
    settingsSetup();

    // Initialize the LED driver
    led.begin();

    // Initialize the global device state manager
    stateManager = new StateManager();
    stateManager->registerLedCallbacks();
    stateManager->setState(NOT_CONNECTED);

    // Initialize devices
    hidSetup();          // HID device
    bleSetup(&sec);      // BLE device with secure session
    sec.init();          // Secure session

    // Register button callbacks — any component can call registerButtonCallback() to hook in

    // Single press callback
    registerButtonCallback(ButtonEvent::SINGLE_PRESS, []() {
        if (stateManager->getState() == PAIRING && sec.securePairingAvailable()) {
            sendString(sec.base64pubKey, 45, true); // Resend public key over HID
        }
    });

    // Hold callback to enter pairing mode
    registerButtonCallback(ButtonEvent::HOLD, []() { sec.enterPairingMode(); });

    hwUIBegin(); // Start button polling task

    // Main loop: LED blink updates
    while (true) {
        led.blinkUpdate(); // Update LED blink state

        // Delay to allow FreeRTOS task switching
        vTaskDelay(10 / portTICK_PERIOD_MS); // ~10ms loop
    }
}
