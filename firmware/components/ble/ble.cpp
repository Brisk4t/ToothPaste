#include "ble.h"
#include "pb_encode.h"
#include "NeoPixelRMT.h"
#include "StateManager.h"
#include "esp_log.h"
#include "esp_mac.h"
extern "C" void bleSetConnTxPowerMax(void); // ble_txpower.c
#include "nimble/nimble_port.h"
#include "nimble/nimble_port_freertos.h"
#include "host/util/util.h"
#include "services/gap/ble_svc_gap.h"
#include "services/gatt/ble_svc_gatt.h"
#include <string>

// Global definitions — declared extern in ble.h for use by ble_auth.cpp and ble_dispatch.cpp
volatile bool bleReady           = false;
uint16_t      responseCharHandle = 0;

QueueHandle_t packetQueue  = xQueueCreate(20, sizeof(RawPacket));
bool          manualDisconnect = false;

char   clientPubKey[70];
size_t clientPubKeyLen = 0;

// Set when a DECRYPT_FAILED notification has been sent for the current
// connection; reset on disconnect so the next connection can report again
bool decryptFailedNotified = false;

static const char* TAG = "BLE";

static SecureSession* bleSession = nullptr; // handed to the input characteristic's writes
static std::string    bleName;              // advertised name, set once at boot
static uint8_t        ownAddrType = BLE_OWN_ADDR_PUBLIC;

// Values served on reads; DeviceInfo is rewritten from other tasks, so it's behind a lock
static uint8_t     macValue[6];
static uint8_t     deviceInfoValue[toothpaste_DeviceInfo_size];
static size_t      deviceInfoLen = 0;
static portMUX_TYPE deviceInfoMux = portMUX_INITIALIZER_UNLOCKED;

// GATT UUIDs, little-endian byte order (the strings in ble.h reversed)
static const ble_uuid128_t SERVICE_UUID128 = BLE_UUID128_INIT(
  0x14, 0x12, 0x8a, 0x76, 0x04, 0xd1, 0x6c, 0x4f, 0x7e, 0x53, 0xf2, 0xe8, 0x00, 0x00, 0xb1, 0x19);
static const ble_uuid128_t INPUT_UUID128 = BLE_UUID128_INIT(
  0x07, 0x59, 0x2c, 0xdd, 0x7d, 0xcf, 0x42, 0xbf, 0x5a, 0x45, 0x7b, 0x2c, 0x19, 0xe1, 0x56, 0x68);
static const ble_uuid128_t RESPONSE_UUID128 = BLE_UUID128_INIT(
  0x08, 0x59, 0x2c, 0xdd, 0x7d, 0xcf, 0x42, 0xbf, 0x5a, 0x45, 0x7b, 0x2c, 0x19, 0xe1, 0x56, 0x68);
static const ble_uuid128_t MAC_UUID128 = BLE_UUID128_INIT(
  0x14, 0x12, 0x8a, 0x76, 0x04, 0xd1, 0x6c, 0x4f, 0x7e, 0x53, 0xf2, 0xe8, 0x02, 0x00, 0xb1, 0x19);
static const ble_uuid128_t DEVICE_INFO_UUID128 = BLE_UUID128_INIT(
  0x14, 0x12, 0x8a, 0x76, 0x04, 0xd1, 0x6c, 0x4f, 0x7e, 0x53, 0xf2, 0xe8, 0x03, 0x00, 0xb1, 0x19);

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

volatile uint32_t bleConnectionGeneration = 0;

// Ask a connection for the short connection interval
static void requestConnParams(uint16_t handle)
{
  ble_gap_upd_params params = {};
  params.itvl_min = BLE_CONN_ITVL_MIN;
  params.itvl_max = BLE_CONN_ITVL_MAX;
  params.latency = BLE_CONN_LATENCY;
  params.supervision_timeout = BLE_CONN_SUPERVISION_TIMEOUT;
  params.min_ce_len = BLE_GAP_INITIAL_CONN_MIN_CE_LEN;
  params.max_ce_len = BLE_GAP_INITIAL_CONN_MAX_CE_LEN;
  int rc = ble_gap_update_params(handle, &params);
  if (rc != 0) {
    ESP_LOGW(TAG, "Connection parameter request on %u failed: %d", handle, rc);
  }
}

// A connection opened: the first one is served, later ones may only take over
// (Allow takeover setting) and are rejected otherwise
static void onConnect(uint16_t handle)
{
  ConnRole role = connAdd(handle);

  if (role == CONN_NONE) {
    ble_gap_terminate(handle, BLE_ERR_REM_USER_CONN_TERM);
    return;
  }

  // Ask the central for a short connection interval, centrals often default to 30-50 ms.
  // Candidates too, so a takeover is fast from the first packet.
  requestConnParams(handle);

  if (role == CONN_ACTIVE) {
    bleConnectionGeneration++; // any code pairing from an earlier connection is now stale
    updateDeviceInfo();        // the client reads it next to pick its pairing screen
    bleSetConnTxPowerMax(); // max power once connected
    stateManager->setState(UNPAIRED);
  }

  bleUpdateAdvertising(); // keep advertising with takeover on, NimBLE stops it on connect
}

// A connection closed: only the active one changes the device state
static void onDisconnect(uint16_t handle)
{
  ConnRole role = connRemove(handle);

  if (role == CONN_ACTIVE) {
    releaseHeldKeys();
    bleConnectionGeneration++;
    decryptFailedNotified = false; // re-arm the per-connection DECRYPT_FAILED throttle
    if (manualDisconnect) {
      manualDisconnect = false;
      stateManager->setState(NOT_CONNECTED);
    }
    else {
      stateManager->setState(DISCONNECTED);
    }
  }

  // A connection opened during a takeover asked for its interval while another one
  // was up and can be left on the central's slow default; ask again now it's alone
  uint16_t sole = connSoleHandle();
  if (sole != BLE_HS_CONN_HANDLE_NONE) {
    requestConnParams(sole);
  }

  bleUpdateAdvertising();
}

// Smallest write worth decoding: a DataPacket with its packetID and a payload field
static constexpr size_t MIN_PACKET_LEN = 4;

// Receive an incoming BLE write, validate length, and push raw bytes onto the packet queue
static void onInputWrite(uint16_t conn, os_mbuf* om)
{
  int64_t t0 = esp_timer_get_time();
  size_t bleLen = OS_MBUF_PKTLEN(om);

  if (bleLen == 0 || bleSession == nullptr) return;

  // Unencrypted code-pairing packets can be as short as ~26 bytes; encrypted ones
  // that are too short fail GCM authentication in decrypt()
  if (bleLen < MIN_PACKET_LEN) {
    ESP_LOGW(TAG, "Characteristic too short! Received length: %d", bleLen);
    stateManager->setState(DROP);
    return;
  }

  ESP_LOGD(TAG, "Received %d bytes on input characteristic", bleLen);

  RawPacket pkt;
  uint16_t copied = 0;
  pkt.len = (bleLen < BLE_MAX_RAW_PACKET) ? (uint16_t)bleLen : (uint16_t)BLE_MAX_RAW_PACKET;
  pkt.conn = conn;
  ble_hs_mbuf_to_flat(om, pkt.data, pkt.len, &copied); // a longer write is truncated, as before

  ESP_LOGD(TAG, "Packet queuing took %lld us", esp_timer_get_time() - t0);

  if (xQueueSend(packetQueue, &pkt, 0) != pdTRUE) {
    ESP_LOGW(TAG, "Packet queue full, dropping packet");
    stateManager->setState(DROP);
  }
}

// GATT access for all characteristics; the characteristic is told apart by arg
enum CharId : uintptr_t { CHR_INPUT, CHR_RESPONSE, CHR_MAC, CHR_DEVICE_INFO };

static int gattAccess(uint16_t conn, uint16_t attrHandle, ble_gatt_access_ctxt* ctxt, void* arg)
{
  CharId id = (CharId)(uintptr_t)arg;

  if (ctxt->op == BLE_GATT_ACCESS_OP_WRITE_CHR) {
    if (id == CHR_INPUT) {
      onInputWrite(conn, ctxt->om);
      return 0;
    }
    return BLE_ATT_ERR_WRITE_NOT_PERMITTED;
  }

  if (ctxt->op == BLE_GATT_ACCESS_OP_READ_CHR) {
    int rc = 0;
    switch (id) {
      case CHR_MAC:
        rc = os_mbuf_append(ctxt->om, macValue, sizeof(macValue));
        break;
      case CHR_DEVICE_INFO: {
        uint8_t copy[sizeof(deviceInfoValue)];
        size_t len;
        portENTER_CRITICAL(&deviceInfoMux);
        len = deviceInfoLen;
        memcpy(copy, deviceInfoValue, len);
        portEXIT_CRITICAL(&deviceInfoMux);
        rc = os_mbuf_append(ctxt->om, copy, len);
        break;
      }
      default:
        break; // the input characteristic reads back empty
    }
    return (rc == 0) ? 0 : BLE_ATT_ERR_INSUFFICIENT_RES;
  }

  return BLE_ATT_ERR_UNLIKELY;
}

// The ToothPaste service: same UUIDs and properties as the Arduino BLE version
static const ble_gatt_chr_def toothpasteChars[] = {
  {
    .uuid = &INPUT_UUID128.u,
    .access_cb = gattAccess,
    .arg = (void*)CHR_INPUT,
    .flags = BLE_GATT_CHR_F_READ | BLE_GATT_CHR_F_WRITE_NO_RSP | BLE_GATT_CHR_F_NOTIFY | BLE_GATT_CHR_F_INDICATE,
  },
  {
    .uuid = &RESPONSE_UUID128.u,
    .access_cb = gattAccess,
    .arg = (void*)CHR_RESPONSE,
    .flags = BLE_GATT_CHR_F_NOTIFY,
    .val_handle = &responseCharHandle,
  },
  {
    .uuid = &MAC_UUID128.u,
    .access_cb = gattAccess,
    .arg = (void*)CHR_MAC,
    .flags = BLE_GATT_CHR_F_READ | BLE_GATT_CHR_F_NOTIFY,
  },
  {
    .uuid = &DEVICE_INFO_UUID128.u,
    .access_cb = gattAccess,
    .arg = (void*)CHR_DEVICE_INFO,
    .flags = BLE_GATT_CHR_F_READ,
  },
  {}, // end of characteristics
};

static const ble_gatt_svc_def gattServices[] = {
  {
    .type = BLE_GATT_SVC_TYPE_PRIMARY,
    .uuid = &SERVICE_UUID128.u,
    .characteristics = toothpasteChars,
  },
  {}, // end of services
};

// GAP events: connections, and restarting advertising when one fails
static int gapEvent(ble_gap_event* event, void*)
{
  switch (event->type) {
    case BLE_GAP_EVENT_CONNECT:
      if (event->connect.status == 0) {
        onConnect(event->connect.conn_handle);
      }
      else {
        ESP_LOGW(TAG, "Connection failed: %d", event->connect.status);
        bleUpdateAdvertising();
      }
      break;

    case BLE_GAP_EVENT_DISCONNECT:
      onDisconnect(event->disconnect.conn.conn_handle);
      break;

    case BLE_GAP_EVENT_ADV_COMPLETE:
      bleUpdateAdvertising();
      break;

    default:
      break;
  }
  return 0;
}

// Advertise the service UUID, with the name in the scan response
void bleStartAdvertising()
{
  if (!bleReady || ble_gap_adv_active()) {
    return;
  }

  ble_hs_adv_fields fields = {};
  fields.flags = BLE_HS_ADV_F_DISC_GEN | BLE_HS_ADV_F_BREDR_UNSUP;
  fields.uuids128 = &SERVICE_UUID128;
  fields.num_uuids128 = 1;
  fields.uuids128_is_complete = 1;
  int rc = ble_gap_adv_set_fields(&fields);
  if (rc != 0) {
    ESP_LOGE(TAG, "Setting advertising data failed: %d", rc);
    return;
  }

  // The scan response holds up to 29 bytes of name; a longer one is sent shortened
  ble_hs_adv_fields rsp = {};
  size_t nameLen = bleName.size() > 29 ? 29 : bleName.size();
  rsp.name = (const uint8_t*)bleName.data();
  rsp.name_len = nameLen;
  rsp.name_is_complete = (nameLen == bleName.size());
  rc = ble_gap_adv_rsp_set_fields(&rsp);
  if (rc != 0) {
    ESP_LOGE(TAG, "Setting scan response failed: %d", rc);
    return;
  }

  ble_gap_adv_params params = {};
  params.conn_mode = BLE_GAP_CONN_MODE_UND;
  params.disc_mode = BLE_GAP_DISC_MODE_GEN;
  rc = ble_gap_adv_start(ownAddrType, nullptr, BLE_HS_FOREVER, &params, gapEvent, nullptr);
  if (rc != 0 && rc != BLE_HS_EALREADY) {
    ESP_LOGE(TAG, "Starting advertising failed: %d", rc);
  }
}

void bleStopAdvertising()
{
  if (ble_gap_adv_active()) {
    ble_gap_adv_stop();
  }
}

// The host reset (controller error): it re-syncs by itself
static void onReset(int reason)
{
  ESP_LOGE(TAG, "NimBLE host reset, reason %d", reason);
}

// The host is in sync with the controller: pick the address and start advertising
static void onSync()
{
  int rc = ble_hs_util_ensure_addr(0);
  if (rc == 0) {
    rc = ble_hs_id_infer_auto(0, &ownAddrType);
  }
  if (rc != 0) {
    ESP_LOGE(TAG, "No usable BLE address: %d", rc);
    return;
  }
  bleReady = true;
  bleUpdateAdvertising();
}

// NimBLE host task
static void hostTask(void*)
{
  nimble_port_run(); // returns only when nimble_port_stop() is called
  nimble_port_freertos_deinit();
}

// Encode the current DeviceInfo into its characteristic
void updateDeviceInfo()
{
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

  portENTER_CRITICAL(&deviceInfoMux);
  memcpy(deviceInfoValue, buffer, stream.bytes_written);
  deviceInfoLen = stream.bytes_written;
  portEXIT_CRITICAL(&deviceInfoMux);
}

// Initialise BLE server, characteristics, and advertising
void bleSetup(SecureSession* session)
{
  bleSession = session;
  connTrackerInit();
  createPacketTask(session);
  startKeyboardTask();

  std::string deviceName;
  session->getDeviceName(deviceName);
  ESP_LOGI(TAG, "Device name: %s", deviceName.c_str());
  bleName = deviceName.length() > 0 ? deviceName : BLE_DEVICE_DEFAULT_NAME;

  // MAC characteristic: the base MAC, last byte first (as the Arduino version sent it)
  uint8_t mac[6];
  esp_efuse_mac_get_default(mac);
  for (int i = 0; i < 6; i++) {
    macValue[i] = mac[5 - i];
  }
  updateDeviceInfo();

  // Controller and host
  ESP_ERROR_CHECK(nimble_port_init());
  ble_hs_cfg.reset_cb = onReset;
  ble_hs_cfg.sync_cb = onSync;
  ble_hs_cfg.store_status_cb = ble_store_util_status_rr;
  // No BLE-level pairing: the session is secured by ToothPaste's own key exchange
  ble_hs_cfg.sm_io_cap = BLE_HS_IO_NO_INPUT_OUTPUT;
  ble_hs_cfg.sm_bonding = 0;
  ble_hs_cfg.sm_mitm = 0;
  ble_hs_cfg.sm_sc = 1;

  // GAP and GATT services, then ours
  ble_svc_gap_init();
  ble_svc_gatt_init();
  ESP_ERROR_CHECK(ble_gatts_count_cfg(gattServices));
  ESP_ERROR_CHECK(ble_gatts_add_svcs(gattServices));
  ble_svc_gap_device_name_set(bleName.c_str());

  nimble_port_freertos_init(hostTask); // advertising starts from onSync
}
