#ifndef BLE_H
#define BLE_H
#include <Arduino.h>
#include <BLEDevice.h>
#include <BLEUtils.h>
#include <BLE2902.h>

#include "esp_log.h"
#include "espHID.h"
#include "SecureSession.h"
#include "toothpacket.pb.h"

#define FIRMWARE_VERSION            "0.11.0"
#define BLE_DEVICE_DEFAULT_NAME     "Toothpaste"
#define SERVICE_UUID                "19b10000-e8f2-537e-4f6c-d104768a1214"
#define TX_TO_TOOTHPASTE_CHARACTERISTIC "6856e119-2c7b-455a-bf42-cf7ddd2c5907"
#define RESPONSE_CHARACTERISTIC     "6856e119-2c7b-455a-bf42-cf7ddd2c5908"
#define MAC_CHARACTERISTIC_UUID     "19b10002-e8f2-537e-4f6c-d104768a1214"
#define DEVICE_INFO_CHARACTERISTIC_UUID "19b10003-e8f2-537e-4f6c-d104768a1214" // DeviceInfo protobuf, read-only

// Max serialized DataPacket: IV(14) + encryptedData(231) + authTag(22) + scalars(~11) ≈ 278 bytes
#define BLE_MAX_RAW_PACKET 320

// Requested connection parameters (interval units: 1.25 ms, timeout units: 10 ms)
#define BLE_CONN_ITVL_MIN            6    // 7.5 ms
#define BLE_CONN_ITVL_MAX            12   // 15 ms
#define BLE_CONN_LATENCY             0    // answer every connection event
#define BLE_CONN_SUPERVISION_TIMEOUT 400  // 4 s

struct RawPacket {
    uint8_t  data[BLE_MAX_RAW_PACKET];
    uint16_t len;
};

// Shared globals — defined in ble.cpp, used across ble_auth.cpp and ble_dispatch.cpp
extern BLECharacteristic* responseCharacteristic;
extern QueueHandle_t      packetQueue;
extern char               clientPubKey[70];
extern size_t             clientPubKeyLen;
extern bool               decryptFailedNotified; // DECRYPT_FAILED notify throttle: one per connection
extern volatile uint32_t  bleConnectionGeneration; // bumped on every connect/disconnect; stales per-connection state

enum NotificationType : uint8_t {
    KEEPALIVE,
    RECV_READY,
    RECV_NOT_READY
};

enum AuthStatus : uint8_t {
    AUTH_FAILED,
    AUTH_SUCCESS
};

struct NotificationPacket {
    NotificationType packetType;
    AuthStatus authStatus;
};

class DeviceServerCallbacks : public BLEServerCallbacks {
public:
    void onConnect(BLEServer* bluServer);
    void onDisconnect(BLEServer* bluServer);
};

class InputCharacteristicCallbacks : public BLECharacteristicCallbacks {
public:
    InputCharacteristicCallbacks(SecureSession* session);
    void onWrite(BLECharacteristic* inputCharacteristic);
private:
    SecureSession* session;
};

void bleSetup(SecureSession* session);
void packetTask(void* params);
void generateSharedSecret(toothpaste_DataPacket* packet, SecureSession* session);
void authenticateClient(toothpaste_DataPacket* packet, SecureSession* session);
bool completePairing(const uint8_t* peerKey, size_t peerKeyLen, const char* peerKeyLabel, SecureSession* session);

// Refresh the DeviceInfo value (firmware version, pairing mode) clients read after connecting
void updateDeviceInfo();

// Code pairing (CPace), see ble_codepair.cpp; only in unsecured mode
bool unsecuredModeEnabled();
void codePairStart(toothpaste_DataPacket* packet, SecureSession* session);
void codePairShare(toothpaste_DataPacket* packet, SecureSession* session);
void codePairConfirm(toothpaste_DataPacket* packet, SecureSession* session);
void notifyCodePairFailed(toothpaste_ResponsePacket_CodePairError reason);
void decryptSendString(toothpaste_DataPacket* packet, SecureSession* session);
// Notify a response whose payload is already encrypted (iv || ciphertext || tag)
void notifyEncryptedResponse(toothpaste_ResponsePacket_ResponseType responseType, const uint8_t* payload, size_t payloadLen);

// Settings requests from the paired client, see ble_settings.cpp
void handleSettingsRequest(const toothpaste_SettingsRequest& request, SecureSession* session);

void notifyResponsePacket(toothpaste_ResponsePacket_ResponseType responseType, const uint8_t* challengeData, size_t challengeDataLen,
                          toothpaste_ResponsePacket_CodePairError codePairError = toothpaste_ResponsePacket_CodePairError_CP_NONE);

#endif // BLE_H
