#ifndef SETTINGS_REGISTRY_H
#define SETTINGS_REGISTRY_H

// Load and apply ToothPaste's settings; call after nvs_flash_init(), before
// the LED, USB and BLE are set up
void settingsSetup();

#endif // SETTINGS_REGISTRY_H
