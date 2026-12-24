//Framework libraries
#include <nvs_flash.h>
#include "sdkconfig.h"
#if CONFIG_TOOTHPASTE_MOSAICO
#include "esp_iris.h"
extern "C" {
#include "iris_ota_support.h" // C header without its own extern "C" guard
}
#endif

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
#if CONFIG_TOOTHPASTE_MOSAICO
    // Report how this boot went to the launcher's crash-loop tracking
    ESP_ERROR_CHECK_WITHOUT_ABORT(esp_iris_boot_probe());
#endif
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

#if CONFIG_TOOTHPASTE_MOSAICO
    // Start ESP-Iris (over UART: ToothPaste owns the USB port) and the launcher's
    // recovery support, so Mosaico's tools can still reach and update the board
    iris_ota_support_start();
#endif

    // Initialize the LED driver
    led.begin();

    // Initialize the global device state manager
    stateManager = new StateManager();
    stateManager->registerLedCallbacks();
    stateManager->setState(NOT_CONNECTED);

#if CONFIG_TOOTHPASTE_MOSAICO
    // Status, settings and pairing on the Mosaico's screen. Started before USB and BLE
    // (as in Mosaico's app template) so the screen comes up even if one of them stalls.
    mosaicoScreenStart(&sec);
#endif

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

#if CONFIG_TOOTHPASTE_MOSAICO
    // Any press of the AI button lights the screen
    registerButtonCallback(ButtonEvent::PRESS, mosaicoScreenWake);
#endif

    hwUIBegin(); // Start button polling task

    // Main loop: LED blink updates
    while (true) {
        led.blinkUpdate(); // Update LED blink state

        // Delay to allow FreeRTOS task switching
        vTaskDelay(10 / portTICK_PERIOD_MS); // ~10ms loop
    }
}
