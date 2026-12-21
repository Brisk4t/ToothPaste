// Code pairing: pair a web app by having it enter a short one-time code that the
// device types onto the host, authenticated with the CPace PAKE (see cpace.h).
//
//   web -> CODE_PAIR_START    nonceA (16)
//   dev  : types a 6-letter code on the host
//   dev -> CODE_PAIR_READY    nonceB (16)                  sid = nonceA || nonceB
//   web -> CODE_PAIR_SHARE    Ya (32) || webPub (65)       ADa = webPub
//   dev -> CODE_PAIR_RESPONSE Yb (32) || devPub (33) || Tb (64)   ADb = devPub
//   web -> CODE_PAIR_CONFIRM  Ta (64)
//   dev  : checks Ta, then enrolls webPub exactly like a typed-key pairing (CHALLENGE + salt)
//
// Both P-256 public keys are part of the CPace transcript, so a matching code
// authenticates them; the ECDH / ATECC enrollment that follows is unchanged.
// Only available in unsecured mode; secure mode (the default) pairs with the typed key only.

#include "ble.h"
#include "settings.h"
#include "StateManager.h"
#include "cpace.h"

#include <climits>
#include <esp_random.h>
#include <esp_timer.h>
#include <freertos/FreeRTOS.h>
#include <freertos/semphr.h>

static const char* TAG = "CODE_PAIR";

// Lowercase letters on the same keys in QWERTY, QWERTZ and AZERTY (no a q w z y m),
// minus ones that are easy to misread (i l o). The device types by key position,
// so these come out the same on all three layouts. 17^6 ≈ 2^24.5 codes.
static const char CODE_ALPHABET[] = "bcdefghjknprstuvx";
static constexpr size_t CODE_ALPHABET_LEN = sizeof(CODE_ALPHABET) - 1;
static constexpr size_t CODE_LEN = 6;

static constexpr size_t NONCE_LEN = 16;
static constexpr size_t WEB_PUBKEY_LEN = 65;  // uncompressed P-256: 0x04 || X || Y
static constexpr size_t DEV_PUBKEY_LEN = SecureSession::PUBKEY_SIZE; // compressed, 33

// CPace channel identifier; must match web/src/services/pairing/codePairing.ts
static const uint8_t CPACE_CI[] = "ToothPaste code pairing v1";
static constexpr size_t CPACE_CI_LEN = sizeof(CPACE_CI) - 1;

// Limits: each code is valid for 2 minutes; a new code at most every 5 s.
// After 5 attempts without a successful pairing, further attempts are locked
// out for 1 min, doubling per attempt up to 1 hour.
static constexpr int64_t CODE_LIFETIME_US      = 120LL * 1000000;
static constexpr int64_t MIN_START_INTERVAL_US = 5LL * 1000000;
static constexpr uint32_t FREE_ATTEMPTS        = 5;
static constexpr int64_t LOCKOUT_BASE_US       = 60LL * 1000000;
static constexpr int64_t LOCKOUT_MAX_US        = 3600LL * 1000000;

// One code pairing attempt; only touched from the packet task
struct CodePairState {
    enum Stage : uint8_t { IDLE, AWAIT_SHARE, AWAIT_CONFIRM } stage = IDLE;
    uint32_t generation = 0;   // bleConnectionGeneration when the attempt started
    uint32_t keypairGen = 0;   // SecureSession::keypairGeneration() of our keypair
    int64_t startedUs = 0;
    char code[CODE_LEN + 1] = {0};
    uint8_t sid[2 * NONCE_LEN] = {0};
    uint8_t devPub[DEV_PUBKEY_LEN] = {0};
    uint8_t webPub[WEB_PUBKEY_LEN] = {0};
    uint8_t Ya[CPACE_POINT_BYTES] = {0};
    uint8_t isk[CPACE_ISK_BYTES] = {0};
};

static CodePairState cp;

// The BLE packet task runs the attempt; the Mosaico screen reads and cancels it
static StaticSemaphore_t cpLockBuf;
static SemaphoreHandle_t cpLock = xSemaphoreCreateMutexStatic(&cpLockBuf);

// Rate limiting, kept across attempts until a pairing succeeds (or reboot)
static bool anyAttemptStarted = false;
static int64_t lastStartUs = 0;
static uint32_t unconfirmedAttempts = 0;
static int64_t lockedUntilUs = 0;

static bool selfTestPassed = false;

// Unsecured mode, from the settings store (SETTING_UNSECURED_MODE)
bool unsecuredModeEnabled()
{
    return settingsGet(SETTING_UNSECURED_MODE) != 0;
}

// End the current attempt; abandonKey frees the pairing keypair it generated
static void resetCodePair(SecureSession* session, bool abandonKey)
{
    if (cp.stage != CodePairState::IDLE && abandonKey) {
        session->abandonPairingKey();
    }
    cpace_wipe(&cp, sizeof(cp));
    cp.stage = CodePairState::IDLE;
}

// Fail the attempt: tell the web app why and drop all its state
static void failCodePair(SecureSession* session, toothpaste_ResponsePacket_CodePairError reason)
{
    ESP_LOGW(TAG, "Code pairing failed, reason %d", (int)reason);
    resetCodePair(session, true);
    notifyCodePairFailed(reason);
}

// Check the attempt is at the expected stage, on this connection, and not expired
static bool checkStage(SecureSession* session, CodePairState::Stage expected)
{
    // A button hold mid-attempt generates a new pairing key in the same slot
    if (cp.stage != CodePairState::IDLE && cp.keypairGen != session->keypairGeneration()) {
        resetCodePair(session, false); // the slot now belongs to the new key: don't free it
        notifyCodePairFailed(toothpaste_ResponsePacket_CodePairError_CP_INTERNAL);
        return false;
    }
    if (cp.stage != expected || cp.generation != bleConnectionGeneration) {
        failCodePair(session, toothpaste_ResponsePacket_CodePairError_CP_BAD_REQUEST);
        return false;
    }
    if (esp_timer_get_time() - cp.startedUs > CODE_LIFETIME_US) {
        failCodePair(session, toothpaste_ResponsePacket_CodePairError_CP_TIMED_OUT);
        return false;
    }
    return true;
}

// Uniform random index below n from the hardware RNG (rejection sampling)
static uint32_t randomBelow(uint32_t n)
{
    const uint32_t limit = UINT32_MAX - (UINT32_MAX % n);
    uint32_t r;
    do {
        r = esp_random();
    } while (r >= limit);
    return r % n;
}

// CODE_PAIR_START: make a keypair and a code, type the code on the host
static void codePairStartLocked(toothpaste_DataPacket* packet, SecureSession* session)
{
    int64_t now = esp_timer_get_time();

    if (!unsecuredModeEnabled()) {
        notifyCodePairFailed(toothpaste_ResponsePacket_CodePairError_CP_NOT_ALLOWED);
        return;
    }

    // Prove this build's CPace matches the spec before using it (once per boot)
    if (!selfTestPassed) {
        int ret = cpace_self_test();
        if (ret != 0) {
            ESP_LOGE(TAG, "CPace self test failed at step %d", ret);
            notifyCodePairFailed(toothpaste_ResponsePacket_CodePairError_CP_INTERNAL);
            return;
        }
        selfTestPassed = true;
    }

    if (packet->encryptedData.size != NONCE_LEN) {
        notifyCodePairFailed(toothpaste_ResponsePacket_CodePairError_CP_BAD_REQUEST);
        return;
    }

    // Every attempt types onto the host, so pace them and lock out repeated failures
    if (anyAttemptStarted && now - lastStartUs < MIN_START_INTERVAL_US) {
        notifyCodePairFailed(toothpaste_ResponsePacket_CodePairError_CP_RATE_LIMITED);
        return;
    }
    if (now < lockedUntilUs) {
        notifyCodePairFailed(toothpaste_ResponsePacket_CodePairError_CP_RATE_LIMITED);
        return;
    }

    resetCodePair(session, true); // drop any earlier unfinished attempt

    anyAttemptStarted = true;
    lastStartUs = now;
    unconfirmedAttempts++;
    if (unconfirmedAttempts >= FREE_ATTEMPTS) {
        uint32_t doublings = unconfirmedAttempts - FREE_ATTEMPTS;
        int64_t lockout = (doublings >= 6) ? LOCKOUT_MAX_US : LOCKOUT_BASE_US << doublings;
        lockedUntilUs = now + (lockout < LOCKOUT_MAX_US ? lockout : LOCKOUT_MAX_US);
    }

    // The new public key goes over BLE, so the secure pairing key (typed out) can't be trusted any more
    session->revokeSecurePairingKey();

    size_t devPubLen = 0;
    if (session->generateKeypair(cp.devPub, devPubLen) != 0 || devPubLen != DEV_PUBKEY_LEN) {
        notifyCodePairFailed(toothpaste_ResponsePacket_CodePairError_CP_INTERNAL);
        resetCodePair(session, false);
        return;
    }

    for (size_t i = 0; i < CODE_LEN; i++) {
        cp.code[i] = CODE_ALPHABET[randomBelow(CODE_ALPHABET_LEN)];
    }
    cp.code[CODE_LEN] = '\0';

    // sid = web nonce || device nonce
    memcpy(cp.sid, packet->encryptedData.bytes, NONCE_LEN);
    esp_fill_random(cp.sid + NONCE_LEN, NONCE_LEN);

    cp.generation = bleConnectionGeneration;
    cp.keypairGen = session->keypairGeneration();
    cp.startedUs = now;
    cp.stage = CodePairState::AWAIT_SHARE;

    // Type the code (letters only, no Enter) into whatever has focus on the host
    sendString(cp.code, CODE_LEN, true);
    ESP_LOGI(TAG, "Code typed, waiting for the web app");

    notifyResponsePacket(toothpaste_ResponsePacket_ResponseType_CODE_PAIR_READY, cp.sid + NONCE_LEN, NONCE_LEN);
}

// CODE_PAIR_SHARE: run our half of CPace and answer with Yb, our key and Tb
static void codePairShareLocked(toothpaste_DataPacket* packet, SecureSession* session)
{
    if (!checkStage(session, CodePairState::AWAIT_SHARE)) {
        return;
    }

    const uint8_t* data = packet->encryptedData.bytes;
    if (packet->encryptedData.size != CPACE_POINT_BYTES + WEB_PUBKEY_LEN || data[CPACE_POINT_BYTES] != 0x04) {
        failCodePair(session, toothpaste_ResponsePacket_CodePairError_CP_BAD_REQUEST);
        return;
    }
    memcpy(cp.Ya, data, CPACE_POINT_BYTES);
    memcpy(cp.webPub, data + CPACE_POINT_BYTES, WEB_PUBKEY_LEN);

    uint8_t g[CPACE_POINT_BYTES], yb[CPACE_SCALAR_BYTES], K[CPACE_POINT_BYTES];
    uint8_t reply[CPACE_POINT_BYTES + DEV_PUBKEY_LEN + CPACE_TAG_BYTES]; // Yb || devPub || Tb
    uint8_t* Yb = reply;
    uint8_t* Tb = reply + CPACE_POINT_BYTES + DEV_PUBKEY_LEN;

    // Generator from the code, our share, and the shared point K (rejects an invalid Ya)
    bool ok = cpace_calculate_generator(g, (const uint8_t*)cp.code, CODE_LEN, CPACE_CI, CPACE_CI_LEN, cp.sid, sizeof(cp.sid)) == 0
           && cpace_new_share(yb, Yb, g) == 0
           && cpace_scalar_mult_vfy(K, yb, cp.Ya) == 0;

    if (ok) {
        // ISK binds both shares and both P-256 keys; Tb proves we used the same code
        cpace_isk_ir(cp.isk, cp.sid, sizeof(cp.sid), K, cp.Ya, cp.webPub, WEB_PUBKEY_LEN, Yb, cp.devPub, DEV_PUBKEY_LEN);
        cpace_confirm_tag(Tb, cp.isk, cp.sid, sizeof(cp.sid), Yb, cp.devPub, DEV_PUBKEY_LEN);
        memcpy(reply + CPACE_POINT_BYTES, cp.devPub, DEV_PUBKEY_LEN);
    }

    cpace_wipe(yb, sizeof(yb));
    cpace_wipe(K, sizeof(K));
    cpace_wipe(g, sizeof(g));

    if (!ok) {
        failCodePair(session, toothpaste_ResponsePacket_CodePairError_CP_BAD_REQUEST);
        return;
    }

    cp.stage = CodePairState::AWAIT_CONFIRM;
    notifyResponsePacket(toothpaste_ResponsePacket_ResponseType_CODE_PAIR_RESPONSE, reply, sizeof(reply));
}

// CODE_PAIR_CONFIRM: check Ta, then enroll the web app's key
static void codePairConfirmLocked(toothpaste_DataPacket* packet, SecureSession* session)
{
    if (!checkStage(session, CodePairState::AWAIT_CONFIRM)) {
        return;
    }

    if (packet->encryptedData.size != CPACE_TAG_BYTES) {
        failCodePair(session, toothpaste_ResponsePacket_CodePairError_CP_BAD_REQUEST);
        return;
    }

    // Only a web app that entered the right code can produce Ta
    uint8_t expected[CPACE_TAG_BYTES];
    cpace_confirm_tag(expected, cp.isk, cp.sid, sizeof(cp.sid), cp.Ya, cp.webPub, WEB_PUBKEY_LEN);
    bool match = cpace_tags_equal(expected, packet->encryptedData.bytes);
    cpace_wipe(expected, sizeof(expected));

    if (!match) {
        failCodePair(session, toothpaste_ResponsePacket_CodePairError_CP_WRONG_CODE);
        return;
    }

    // Enrollment label: the key's base64 text, truncated the way authenticateClient()
    // truncates the AUTH packet on reconnect
    unsigned char b64[96];
    size_t b64Len = 0;
    mbedtls_base64_encode(b64, sizeof(b64), &b64Len, cp.webPub, WEB_PUBKEY_LEN);
    size_t labelLen = (b64Len < sizeof(clientPubKey) - 1) ? b64Len : sizeof(clientPubKey) - 1;
    char label[sizeof(clientPubKey)];
    memcpy(label, b64, labelLen);
    label[labelLen] = '\0';

    uint8_t webPub[WEB_PUBKEY_LEN];
    memcpy(webPub, cp.webPub, WEB_PUBKEY_LEN);
    resetCodePair(session, false); // keep the keypair: completePairing() uses it

    unconfirmedAttempts = 0;
    lockedUntilUs = 0;
    ESP_LOGI(TAG, "Code confirmed, enrolling client");

    if (!completePairing(webPub, WEB_PUBKEY_LEN, label, session)) {
        session->abandonPairingKey();
        notifyCodePairFailed(toothpaste_ResponsePacket_CodePairError_CP_INTERNAL);
    }
}

// Tell the web app a code pairing attempt was refused or failed
// Public entry points: each step runs under cpLock
void codePairStart(toothpaste_DataPacket* packet, SecureSession* session)
{
    xSemaphoreTake(cpLock, portMAX_DELAY);
    codePairStartLocked(packet, session);
    xSemaphoreGive(cpLock);
}

void codePairShare(toothpaste_DataPacket* packet, SecureSession* session)
{
    xSemaphoreTake(cpLock, portMAX_DELAY);
    codePairShareLocked(packet, session);
    xSemaphoreGive(cpLock);
}

void codePairConfirm(toothpaste_DataPacket* packet, SecureSession* session)
{
    xSemaphoreTake(cpLock, portMAX_DELAY);
    codePairConfirmLocked(packet, session);
    xSemaphoreGive(cpLock);
}

int codePairSnapshot(char code[7], uint32_t* secondsLeft)
{
    // Never wait: the packet task may be busy with CPace math
    if (xSemaphoreTake(cpLock, 0) != pdTRUE) {
        return -1;
    }
    int active = 0;
    const int64_t ageUs = esp_timer_get_time() - cp.startedUs;
    if (cp.stage != CodePairState::IDLE && cp.generation == bleConnectionGeneration
        && ageUs < CODE_LIFETIME_US) {
        memcpy(code, cp.code, CODE_LEN + 1);
        *secondsLeft = (uint32_t)((CODE_LIFETIME_US - ageUs + 999999) / 1000000);
        active = 1;
    }
    xSemaphoreGive(cpLock);
    return active;
}

void codePairCancel(SecureSession* session)
{
    xSemaphoreTake(cpLock, portMAX_DELAY);
    if (cp.stage != CodePairState::IDLE) {
        ESP_LOGI(TAG, "Code pairing cancelled on the device");
        // No dedicated reason in the protocol yet: the web app treats it like an expired code
        failCodePair(session, toothpaste_ResponsePacket_CodePairError_CP_TIMED_OUT);
    }
    xSemaphoreGive(cpLock);
}

void notifyCodePairFailed(toothpaste_ResponsePacket_CodePairError reason)
{
    notifyResponsePacket(toothpaste_ResponsePacket_ResponseType_CODE_PAIR_FAILED, nullptr, 0, reason);
}
