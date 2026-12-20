#include "ble.h"
#include "pb_encode.h"
#include "NeoPixelRMT.h"
#include "StateManager.h"
#include "esp_log.h"

// Global definitions — declared extern in ble.h for use by ble_auth.cpp and ble_dispatch.cpp
BLEServer*         bluServer              = NULL;
BLECharacteristic* inputCharacteristic    = NULL;
BLECharacteristic* responseCharacteristic = NULL;
BLECharacteristic* macCharacteristic      = NULL;
BLECharacteristic* deviceInfoCharacteristic = NULL;

QueueHandle_t packetQueue  = xQueueCreate(20, sizeof(RawPacket));
bool          manualDisconnect = false;

char   clientPubKey[70];
size_t clientPubKeyLen = 0;

// Set when a DECRYPT_FAILED notification has been sent for the current
// connection; reset on disconnect so the next connection can report again
bool decryptFailedNotified = false;

static const char* TAG = "BLE";

static void createPacketTask(SecureSession* sec) {
  xTaskCreatePinnedToCore(
    packetTask,
    "PacketWorker",
    8192,
    sec, // persistent task shares 1 ECDH session
    1,
    nullptr,
    1
  );
}

// Handle Connect
volatile uint32_t bleConnectionGeneration = 0;

void DeviceServerCallbacks::onConnect(BLEServer* bluServer)
{
  bleConnectionGeneration++; // any code pairing from an earlier connection is now stale
  updateDeviceInfo();        // the client reads it next to pick its pairing screen
  int connectedCount = bluServer->getConnectedCount();

  if (connectedCount == 0) {
    esp_ble_tx_power_set(ESP_BLE_PWR_TYPE_CONN_HDL0, ESP_PWR_LVL_P9); // max power once connected

    // Ask the central for a short connection interval, centrals often default to 30-50 ms.
    bluServer->requestConnParams(bluServer->getConnId(),
      BLE_CONN_ITVL_MIN, BLE_CONN_ITVL_MAX, BLE_CONN_LATENCY, BLE_CONN_SUPERVISION_TIMEOUT);

    stateManager->setState(UNPAIRED);
  }
  // TODO: improve multi-client rejection strategy
  else {
    uint16_t newClient = bluServer->getConnId();
    bluServer->disconnect(newClient);
  }
}

// Handle Disconnect
void DeviceServerCallbacks::onDisconnect(BLEServer* bluServer)
{
  bleConnectionGeneration++;
  // getConnectedCount() hasn't decremented yet when this fires, so still shows 1 at true disconnect
  if (bluServer->getConnectedCount() <= 1) {
    decryptFailedNotified = false; // re-arm the per-connection DECRYPT_FAILED throttle
    if (manualDisconnect) {
      manualDisconnect = false;
      stateManager->setState(NOT_CONNECTED);
      return;
    }
    stateManager->setState(DISCONNECTED);
    bluServer->startAdvertising();
  }
}

// Callback constructor for BLE Input Characteristic events
InputCharacteristicCallbacks::InputCharacteristicCallbacks(SecureSession* session) : session(session) {}

// Smallest write worth decoding: a DataPacket with its packetID and a payload field
static constexpr size_t MIN_PACKET_LEN = 4;

// Receive an incoming BLE write, validate length, and push raw bytes onto the packet queue
void InputCharacteristicCallbacks::onWrite(BLECharacteristic* inputCharacteristic)
{
  int64_t t0 = esp_timer_get_time();
  const uint8_t* bleData = inputCharacteristic->getData();
  size_t bleLen = inputCharacteristic->getLength();

  if (bleLen == 0 || session == nullptr) return;

  // Unencrypted code-pairing packets can be as short as ~26 bytes; encrypted ones
  // that are too short fail GCM authentication in decrypt()
  if (bleLen < MIN_PACKET_LEN) {
    ESP_LOGW(TAG, "Characteristic too short! Received length: %d", bleLen);
    stateManager->setState(DROP);
    return;
  }

  ESP_LOGD(TAG, "Received %d bytes on input characteristic", bleLen);

  RawPacket pkt;
  pkt.len = (bleLen < BLE_MAX_RAW_PACKET) ? (uint16_t)bleLen : (uint16_t)BLE_MAX_RAW_PACKET;
  memcpy(pkt.data, bleData, pkt.len);

  ESP_LOGD(TAG, "Packet queuing took %lld us", esp_timer_get_time() - t0);

  if (xQueueSend(packetQueue, &pkt, 0) != pdTRUE) {
    ESP_LOGW(TAG, "Packet queue full, dropping packet");
    stateManager->setState(DROP);
  }
}

// Encode the current DeviceInfo into its characteristic
void updateDeviceInfo()
{
  if (deviceInfoCharacteristic == nullptr) {
    return;
  }

  toothpaste_DeviceInfo info = toothpaste_DeviceInfo_init_default;
  strncpy(info.firmwareVersion, FIRMWARE_VERSION, sizeof(info.firmwareVersion) - 1);
  info.pairingMode = unsecuredModeEnabled()
    ? toothpaste_DeviceInfo_PairingMode_UNSECURED
    : toothpaste_DeviceInfo_PairingMode_SECURE;

  uint8_t buffer[toothpaste_DeviceInfo_size];
  pb_ostream_t stream = pb_ostream_from_buffer(buffer, sizeof(buffer));
  if (!pb_encode(&stream, toothpaste_DeviceInfo_fields, &info)) {
    ESP_LOGE(TAG, "Encoding DeviceInfo failed: %s", PB_GET_ERROR(&stream));
    return;
  }
  deviceInfoCharacteristic->setValue(buffer, stream.bytes_written);
}

// Initialise BLE server, characteristics, and advertising
void bleSetup(SecureSession* session)
{
  createPacketTask(session);
  startKeyboardTask();

  String deviceName;
  session->getDeviceName(deviceName);
  ESP_LOGI(TAG, "Device name: %s", deviceName.c_str());

  BLEDevice::init(deviceName.length() > 0 ? deviceName.c_str() : BLE_DEVICE_DEFAULT_NAME);

  bluServer = BLEDevice::createServer();
  bluServer->setCallbacks(new DeviceServerCallbacks());

  BLEService* pService = bluServer->createService(SERVICE_UUID);

  inputCharacteristic = pService->createCharacteristic(
    TX_TO_TOOTHPASTE_CHARACTERISTIC,
    BLECharacteristic::PROPERTY_READ     |
    BLECharacteristic::PROPERTY_WRITE_NR |
    BLECharacteristic::PROPERTY_NOTIFY   |
    BLECharacteristic::PROPERTY_INDICATE);
  inputCharacteristic->setCallbacks(new InputCharacteristicCallbacks(session));

  responseCharacteristic = pService->createCharacteristic(
    RESPONSE_CHARACTERISTIC,
    BLECharacteristic::PROPERTY_NOTIFY);

  macCharacteristic = pService->createCharacteristic(
    MAC_CHARACTERISTIC_UUID,
    BLECharacteristic::PROPERTY_READ |
    BLECharacteristic::PROPERTY_NOTIFY);

  uint64_t mac = ESP.getEfuseMac();
  uint8_t initialValue[6];
  for (int i = 0; i < 6; i++) {
    initialValue[i] = (mac >> (8 * (5 - i))) & 0xFF;
  }
  macCharacteristic->setValue(initialValue, 6);

  deviceInfoCharacteristic = pService->createCharacteristic(
    DEVICE_INFO_CHARACTERISTIC_UUID,
    BLECharacteristic::PROPERTY_READ);
  updateDeviceInfo();

  pService->start();

  BLEAdvertising* pAdvertising = BLEDevice::getAdvertising();
  pAdvertising->addServiceUUID(SERVICE_UUID);
  pAdvertising->setScanResponse(true);
  pAdvertising->setMinPreferred(0x0);
  BLEDevice::startAdvertising();
}
