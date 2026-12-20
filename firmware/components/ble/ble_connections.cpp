// Tracks every BLE connection and its role, so a paired device can take over
// from the connected one when the "Allow takeover" setting is on.
//
//   ACTIVE     the one connection whose packets are handled, as before
//   CANDIDATE  a later connection, allowed only with takeover on; it may send
//              nothing but a reconnect AUTH. If its key is enrolled it becomes
//              ACTIVE and the old connection is closed; otherwise it is closed.
//   LEAVING    being closed; its packets are dropped
//
// GAP callbacks run in the NimBLE host task, packets are handled in the packet
// task and kicks in the esp_timer task, so the table is behind a spinlock.

#include "ble.h"
#include "settings.h"
#include "esp_timer.h"
#include "host/ble_hs.h"

static const char* TAG = "BLE_CONN";

// A candidate that hasn't authenticated by then is told BUSY and closed
static constexpr int64_t CANDIDATE_TIMEOUT_US = 10 * 1000 * 1000;
// Delay between a TAKEN_OVER/BUSY notification and closing, so it gets out first
static constexpr int64_t KICK_GRACE_US = 300 * 1000;
static constexpr uint64_t HOUSEKEEPING_PERIOD_US = 250 * 1000;

static constexpr size_t MAX_CONNS = CONFIG_BT_NIMBLE_MAX_CONNECTIONS;

struct ConnEntry {
  uint16_t handle;
  ConnRole role;     // CONN_NONE marks a free entry
  int64_t  kickAt;   // esp_timer time to act on, 0 = never
  bool     busySent; // a timed-out candidate has been told BUSY
};

static ConnEntry conns[MAX_CONNS];
static portMUX_TYPE connMux = portMUX_INITIALIZER_UNLOCKED;
static esp_timer_handle_t housekeepingTimer = nullptr;

// Connection whose packet the packet task is handling; replies go to it
uint16_t responseConn = BLE_HS_CONN_HANDLE_NONE;

// Find a handle's entry; call with connMux held
static ConnEntry* findLocked(uint16_t handle)
{
  for (auto& c : conns) {
    if (c.role != CONN_NONE && c.handle == handle) {
      return &c;
    }
  }
  return nullptr;
}

// Find the active entry; call with connMux held
static ConnEntry* activeLocked()
{
  for (auto& c : conns) {
    if (c.role == CONN_ACTIVE) {
      return &c;
    }
  }
  return nullptr;
}

bool takeoverEnabled()
{
  return settingsGet(SETTING_ALLOW_TAKEOVER) != 0;
}

ConnRole connAdd(uint16_t handle)
{
  bool takeover = takeoverEnabled();
  ConnRole role = CONN_NONE;

  portENTER_CRITICAL(&connMux);
  if (activeLocked() == nullptr) {
    role = CONN_ACTIVE;
  }
  else if (takeover) {
    role = CONN_CANDIDATE;
  }

  if (role != CONN_NONE) {
    ConnEntry* slot = nullptr;
    for (auto& c : conns) {
      if (c.role == CONN_NONE) {
        slot = &c;
        break;
      }
    }
    if (slot != nullptr) {
      slot->handle = handle;
      slot->role = role;
      slot->kickAt = (role == CONN_CANDIDATE) ? esp_timer_get_time() + CANDIDATE_TIMEOUT_US : 0;
      slot->busySent = false;
    }
    else {
      role = CONN_NONE; // table full, can't happen with one entry per NimBLE connection
    }
  }
  portEXIT_CRITICAL(&connMux);

  ESP_LOGI(TAG, "Connection %u joined as %s", handle,
    role == CONN_ACTIVE ? "active" : role == CONN_CANDIDATE ? "candidate" : "rejected");
  return role;
}

ConnRole connRemove(uint16_t handle)
{
  ConnRole role = CONN_NONE;
  portENTER_CRITICAL(&connMux);
  ConnEntry* c = findLocked(handle);
  if (c != nullptr) {
    role = c->role;
    c->role = CONN_NONE;
  }
  portEXIT_CRITICAL(&connMux);
  return role;
}

ConnRole connRole(uint16_t handle)
{
  portENTER_CRITICAL(&connMux);
  ConnEntry* c = findLocked(handle);
  ConnRole role = (c != nullptr) ? c->role : CONN_NONE;
  portEXIT_CRITICAL(&connMux);
  return role;
}

bool connPromoteIfNoActive(uint16_t handle)
{
  bool promoted = false;
  portENTER_CRITICAL(&connMux);
  ConnEntry* c = findLocked(handle);
  if (c != nullptr && c->role == CONN_CANDIDATE && activeLocked() == nullptr) {
    c->role = CONN_ACTIVE;
    c->kickAt = 0;
    promoted = true;
  }
  portEXIT_CRITICAL(&connMux);
  return promoted;
}

uint16_t connTakeOver(uint16_t candidate)
{
  uint16_t old = BLE_HS_CONN_HANDLE_NONE;
  portENTER_CRITICAL(&connMux);
  ConnEntry* oldEntry = activeLocked();
  if (oldEntry != nullptr) {
    old = oldEntry->handle;
    oldEntry->role = CONN_LEAVING;
    oldEntry->kickAt = esp_timer_get_time() + KICK_GRACE_US;
  }
  ConnEntry* c = findLocked(candidate);
  if (c != nullptr) {
    c->role = CONN_ACTIVE;
    c->kickAt = 0;
  }
  portEXIT_CRITICAL(&connMux);

  ESP_LOGI(TAG, "Connection %u took over from %u", candidate, old);
  return old;
}

uint16_t connSoleHandle()
{
  uint16_t handle = BLE_HS_CONN_HANDLE_NONE;
  size_t count = 0;
  portENTER_CRITICAL(&connMux);
  for (auto& c : conns) {
    if (c.role != CONN_NONE) {
      handle = c.handle;
      count++;
    }
  }
  portEXIT_CRITICAL(&connMux);
  return (count == 1) ? handle : BLE_HS_CONN_HANDLE_NONE;
}

void connKickSoon(uint16_t handle)
{
  portENTER_CRITICAL(&connMux);
  ConnEntry* c = findLocked(handle);
  if (c != nullptr) {
    c->role = CONN_LEAVING;
    c->kickAt = esp_timer_get_time() + KICK_GRACE_US;
  }
  portEXIT_CRITICAL(&connMux);
}

// Tell every candidate it can't take over and close it (takeover turned off)
static void rejectCandidates()
{
  uint16_t handles[MAX_CONNS];
  size_t n = 0;
  portENTER_CRITICAL(&connMux);
  for (auto& c : conns) {
    if (c.role == CONN_CANDIDATE) {
      handles[n++] = c.handle;
      c.role = CONN_LEAVING;
      c.kickAt = esp_timer_get_time() + KICK_GRACE_US;
    }
  }
  portEXIT_CRITICAL(&connMux);

  for (size_t i = 0; i < n; i++) {
    notifyResponsePacketTo(handles[i], toothpaste_ResponsePacket_ResponseType_BUSY, nullptr, 0);
  }
}

// Advertise when nobody is connected, or with takeover on while a slot is free
void bleUpdateAdvertising()
{
  if (bluServer == nullptr) {
    return; // BLE not started yet (settings are applied at boot, before bleSetup)
  }

  size_t count = 0;
  portENTER_CRITICAL(&connMux);
  for (auto& c : conns) {
    if (c.role != CONN_NONE) {
      count++;
    }
  }
  portEXIT_CRITICAL(&connMux);

  bool advertise = (count == 0) || (takeoverEnabled() && count < MAX_CONNS);
  BLEAdvertising* adv = BLEDevice::getAdvertising();
  if (advertise && !adv->isAdvertising()) {
    BLEDevice::startAdvertising();
  }
  else if (!advertise && adv->isAdvertising()) {
    BLEDevice::stopAdvertising();
  }
}

void applyAllowTakeover(int32_t enabled)
{
  if (bluServer == nullptr) {
    return;
  }
  if (!enabled) {
    rejectCandidates();
  }
  bleUpdateAdvertising();
}

// Periodic: tell timed-out candidates BUSY, then close anything whose time is up
static void housekeeping(void*)
{
  int64_t now = esp_timer_get_time();
  uint16_t busy[MAX_CONNS], kick[MAX_CONNS];
  size_t nBusy = 0, nKick = 0;

  portENTER_CRITICAL(&connMux);
  for (auto& c : conns) {
    if (c.role == CONN_NONE || c.kickAt == 0 || now < c.kickAt) {
      continue;
    }
    if (c.role == CONN_CANDIDATE && !c.busySent) {
      busy[nBusy++] = c.handle;
      c.busySent = true;
      c.role = CONN_LEAVING;
      c.kickAt = now + KICK_GRACE_US;
    }
    else {
      kick[nKick++] = c.handle;
      c.kickAt = 0; // close once; the disconnect callback frees the entry
    }
  }
  portEXIT_CRITICAL(&connMux);

  for (size_t i = 0; i < nBusy; i++) {
    ESP_LOGI(TAG, "Candidate %u didn't authenticate in time", busy[i]);
    notifyResponsePacketTo(busy[i], toothpaste_ResponsePacket_ResponseType_BUSY, nullptr, 0);
  }
  for (size_t i = 0; i < nKick; i++) {
    ESP_LOGI(TAG, "Closing connection %u", kick[i]);
    ble_gap_terminate(kick[i], BLE_ERR_REM_USER_CONN_TERM);
  }
}

void connTrackerInit()
{
  const esp_timer_create_args_t args = {
    .callback = housekeeping,
    .arg = nullptr,
    .dispatch_method = ESP_TIMER_TASK,
    .name = "ble_conn",
    .skip_unhandled_events = true,
  };
  ESP_ERROR_CHECK(esp_timer_create(&args, &housekeepingTimer));
  ESP_ERROR_CHECK(esp_timer_start_periodic(housekeepingTimer, HOUSEKEEPING_PERIOD_US));
}

void sendResponseNotification(uint16_t conn, const uint8_t* data, size_t len)
{
  if (conn == BLE_HS_CONN_HANDLE_NONE || responseCharacteristic == nullptr) {
    return;
  }
  // Notify only this connection; BLECharacteristic::notify() would reach every client
  os_mbuf* om = ble_hs_mbuf_from_flat(data, len);
  if (om == nullptr) {
    ESP_LOGE(TAG, "No buffer for notification to %u", conn);
    return;
  }
  int rc = ble_gatts_notify_custom(conn, responseCharacteristic->getHandle(), om); // consumes om
  if (rc != 0) {
    ESP_LOGW(TAG, "Notification to %u failed: %d", conn, rc);
  }
}
