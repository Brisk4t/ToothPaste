#include "ble.h"
#include "StateManager.h"

static const char* TAG = "BLE_AUTH";

// Derive a new ECDH shared secret and session AES key from a pairing AUTH packet
void generateSharedSecret(toothpaste_DataPacket* packet, SecureSession* session)
{
  uint8_t peerKeyArray[65];
  size_t peerKeyLen = 0;

  // Copy the base64 key bytes into a null-terminated char array
  size_t base64InputLen = packet->dataLen;
  char base64Input[70];
  size_t copyLen = (base64InputLen < sizeof(base64Input) - 1) ? base64InputLen : sizeof(base64Input) - 1;
  memcpy(base64Input, packet->encryptedData.bytes, copyLen);
  base64Input[copyLen] = '\0';
  
  // Decode the base64 public key from the packet 
  int ret = mbedtls_base64_decode(
    peerKeyArray,
    sizeof(peerKeyArray),
    &peerKeyLen,
    packet->encryptedData.bytes,
    base64InputLen);

  if (ret != 0) {
    ESP_LOGE(TAG, "Base64 decode failed, err %d", ret);
    stateManager->setState(ERROR);
    return;
  }
  ESP_LOGD(TAG, "Base64 decoded, peer public key, length: %d", peerKeyLen);

  completePairing(peerKeyArray, peerKeyLen, base64Input, session);
}

bool completePairing(const uint8_t* peerKey, size_t peerKeyLen, const char* peerKeyLabel, SecureSession* session)
{
  bool ok = (session->computeSharedSecret(peerKey, peerKeyLen, peerKeyLabel) == 0);
  if (ok) {
    ESP_LOGI(TAG, "Shared secret computed, AES key derived");
    clientPubKeyLen = strnlen(peerKeyLabel, sizeof(clientPubKey) - 1);
    memcpy(clientPubKey, peerKeyLabel, clientPubKeyLen);
    clientPubKey[clientPubKeyLen] = '\0';
    notifyResponsePacket(toothpaste_ResponsePacket_ResponseType_CHALLENGE, session->sessionSalt, sizeof(session->sessionSalt));
  }
  else {
    ESP_LOGE(TAG, "Shared secret computation failed");
    stateManager->setState(ERROR);
  }

  session->revokeSecurePairingKey(); // pairing mode ends either way
  stateManager->setState(READY);
  ESP_LOGI(TAG, "Pairing mode disabled");
  return ok;
}

// Decode a reconnecting client's base64 public key and, if it is enrolled, load
// its session key. clientPubKey and the session only change when it is enrolled,
// so a failed attempt (e.g. a takeover candidate) leaves the active session working.
bool loadEnrolledClient(toothpaste_DataPacket* packet, SecureSession* session)
{
  uint8_t peerKeyArray[65];
  size_t peerKeyLen = 0;
  int ret = mbedtls_base64_decode(
    peerKeyArray,
    sizeof(peerKeyArray),
    &peerKeyLen,
    packet->encryptedData.bytes,
    packet->encryptedData.size);

  if (ret != 0) {
    ESP_LOGE(TAG, "Base64 decode failed, err %d", ret);
    return false;
  }
  ESP_LOGD(TAG, "Base64 decoded peer public key, length: %zu", peerKeyLen);

  // The base64 form labels the client's slot and is kept for decrypt()
  char base64Key[sizeof(clientPubKey)];
  size_t keyLen = (packet->encryptedData.size < sizeof(base64Key) - 1)
                  ? packet->encryptedData.size : sizeof(base64Key) - 1;
  memcpy(base64Key, packet->encryptedData.bytes, keyLen);
  base64Key[keyLen] = '\0';

  // Load the enrolled client and compute shared secret on-the-fly
  if (!session->loadIfEnrolled(peerKeyArray, peerKeyLen, base64Key)) {
    ESP_LOGW(TAG, "Client not enrolled or shared secret computation failed");
    return false;
  }

  memcpy(clientPubKey, base64Key, keyLen + 1);
  clientPubKeyLen = keyLen;
  ESP_LOGI(TAG, "Client authenticated and shared secret computed");
  return true;
}

// Check whether a reconnecting client is enrolled; compute the session key if so
void authenticateClient(toothpaste_DataPacket* packet, SecureSession* session)
{
  ESP_LOGD(TAG, "Entered authenticateClient");

  if (!loadEnrolledClient(packet, session)) {
    notifyResponsePacket(toothpaste_ResponsePacket_ResponseType_PEER_UNKNOWN, nullptr, 0);
    stateManager->setState(UNPAIRED);
    return;
  }

  notifyResponsePacket(toothpaste_ResponsePacket_ResponseType_CHALLENGE, session->sessionSalt, sizeof(session->sessionSalt));
  stateManager->setState(READY);
}
