// Connection TX power, set from C: the ESP32-S31 esp_bt.h in Mosaico's pinned ESP-IDF
// doesn't compile as C++ (it uses its power enums before declaring them)
#include "esp_bt.h"

// Raise the first connection's transmit power to +9 dBm
void bleSetConnTxPowerMax(void)
{
    esp_ble_tx_power_set(ESP_BLE_PWR_TYPE_CONN_HDL0, ESP_PWR_LVL_P9);
}
