#include <string>
#include <esp_log.h>
#include <psa/crypto.h>
#include <mbedtls/md.h>      // Hash-only API (MD5 peer label); public in Mbed TLS 3.6 and 4.x
#include <mbedtls/base64.h>
#include <esp_timer.h>

#ifndef USE_SOFTWARE_CRYPTO
#include "cryptoauthlib.h"
#endif

#include "toothpacket.pb.h"
#include "SlotManager.h"


#ifndef SECURESESSION_H
#define SECURESESSION_H


class SecureSession {
public:
    static constexpr size_t ENC_KEYSIZE = 32;    // 256-bit (32 byte) AES and ECDH keys
    static constexpr size_t PUBKEY_SIZE = 33;    // Uncompressed point size for secp256r1
    
    static constexpr size_t IV_SIZE = 12;        // Recommended IV size for AES-GCM
    static constexpr size_t TAG_SIZE = 16;       // AES-GCM authentication tag size
    static constexpr size_t MAX_AEAD_LEN = 256;  // Largest plaintext/ciphertext accepted by encrypt()/decrypt()
    static constexpr size_t HEADER_SIZE = 4;     // Size of the header  [packetId(0), slowmode(1), packetNumber(2), totalPackets(3)]
    
    static constexpr size_t MAX_PAIRED_DEVICES = 5; // Number of devices that can be registered as 'transmitters' at once

    SecureSession();
    ~SecureSession();


    unsigned char sessionSalt[32] = {0}; // Salt for the current session
    char base64pubKey[45] = {0};         // Base64-encoded local public key, populated by enterPairingMode()


    // Initialize PSA Crypto subsystem; must be called before other operations
    int init();

    // Generate ECDH keypair, output public key bytes
    int generateKeypair(uint8_t outPublicKey[PUBKEY_SIZE], size_t& outPubLen);

    // Trigger pairing: generate keypair, encode, set device state, and schedule HID transmission
    void enterPairingMode();

    // Leave secure pairing without pairing: stop typing the key, drop it, and return to
    // the state before enterPairingMode(). Does nothing outside pairing mode.
    void cancelPairingMode();

    // True while the key typed out by enterPairingMode() may still be used for secure pairing (AUTH)
    bool securePairingAvailable() const { return securePairingKeyValid; }

    // Stop the secure pairing key from being typed or accepted. Code pairing calls this
    // because it sends the device public key over BLE, so that key is no longer a secret.
    void revokeSecurePairingKey();

    // Drop the keypair made for a pairing that didn't finish: frees the reserved slot
    void abandonPairingKey();

    // Bumped by every generateKeypair(); lets a pairing notice its keypair was replaced
    uint32_t keypairGeneration() const { return keypairGeneration_; }

    // Compute shared secret given peer public key bytes
    int computeSharedSecret(const uint8_t peerPublicKey[PUBKEY_SIZE], size_t peerPubLen, const char* base64pubKey);

    // Encrypt plaintext buffer, outputs ciphertext and auth tag
    int encrypt(
        const uint8_t* plaintext, size_t plaintext_len,
        uint8_t* ciphertext,
        uint8_t IV[IV_SIZE],
        uint8_t TAG[TAG_SIZE],
        const char* base64pubKey);

    // Decrypt ciphertext buffer using IV and auth tag
    int decrypt(
        const uint8_t IV[IV_SIZE],
        size_t ciphertext_len,
        const uint8_t* ciphertext, 
        const uint8_t TAG[TAG_SIZE],
        uint8_t* plaintext_out,
        const char* base64pubKey
    );
    
    int decrypt(toothpaste_DataPacket* packet, uint8_t* decrypted_out, const char* base64pubKey);

    bool isSharedSecretReady() const { return sharedReady; }

    // Forget every paired client: slot mappings, and the stored private keys in software mode.
    // ATECC keys stay in their slots but nothing points at them; new pairings overwrite them.
    void forgetAllClients();

    // Check if an AUTH packet is known and compute shared secret on-the-fly
    bool loadIfEnrolled(const uint8_t* peerPublicKey, size_t peerPubLen, const char* base64pubKey);

    // Device name functions 
    bool getDeviceName(std::string &deviceName);
    bool setDeviceName(const char* deviceName);

    // Derive AES key from stored shared secret on-demand
    int deriveAESKeyFromSecret(const char* base64pubKey);

private:

    uint8_t sharedSecret[ENC_KEYSIZE]; // Shared secret buffer (RAM in software mode; stays in ATECC TempKey on hardware)

#ifndef USE_SOFTWARE_CRYPTO
    ATCAIfaceCfg cfg;
#endif

    // Shared secret and session key management
    std::string hashKey(const char* longKey);
    bool sharedReady;
    
    // Session AES key - generated once per session from shared secret, used for all packets
    uint8_t aesKey[ENC_KEYSIZE];
    bool aesKeyReady;


    SlotManager slotManager_;

    // Secure pairing: the typed key is usable until code pairing reveals a key over BLE
    bool securePairingKeyValid = false;
    uint32_t keypairGeneration_ = 0;
    esp_timer_handle_t pubKeyTimer = nullptr; // one-shot timer that types the key after 5 s
    int stateBeforePairing_ = 0;              // DeviceState to restore when pairing is cancelled

    // Internal helper functions

    // Persist peer key mapping (and private key in software mode) to NVS after ECDH
    int commitPeerKey(std::string base64Input);
    

    
    // HKDF key derivation using SHA-256
    int hkdf_sha256(const uint8_t *salt, size_t salt_len,
                const uint8_t *ikm, size_t ikm_len,
                const uint8_t *info, size_t info_len,
                uint8_t *okm, size_t okm_len);
    
    // Debug helper to print bytes as base64
    void printBase64(const uint8_t * data, size_t dataLen);

};

#endif