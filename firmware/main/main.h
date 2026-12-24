
#include "NeoPixelRMT.h"
#include "SecureSession.h"
#include "hwUI.h"
#include "StateManager.h"
#include "sdkconfig.h"

#if CONFIG_TOOTHPASTE_MOSAICO
// Start the ESP-Mosaico screen (main/mosaico_screen.cpp)
void mosaicoScreenStart(SecureSession* sec);

// Light the screen if it has dimmed
void mosaicoScreenWake();
#endif


// #define SERVICE_UUID        "19b10000-e8f2-537e-4f6c-d104768a1214"
// #define INPUT_STRING_CHARACTERISTIC "6856e119-2c7b-455a-bf42-cf7ddd2c5907"
// #define LED_CHARACTERISTIC_UUID "19b10002-e8f2-537e-4f6c-d104768a1214"