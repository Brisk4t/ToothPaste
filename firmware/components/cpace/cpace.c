// CPace (draft-irtf-cfrg-cpace-20), cipher suite CPACE-RISTR255-SHA512, on libsodium.
// See cpace.h for the protocol summary.

#include "cpace.h"

#include <string.h>
#include <sodium.h>

static const uint8_t DSI[] = "CPaceRistretto255";          // G.DSI
static const uint8_t DSI_ISK[] = "CPaceRistretto255_ISK";  // G.DSI || "_ISK"
static const uint8_t DSI_MAC[] = "CPaceMac";               // key-confirmation prefix
#define DSI_LEN     (sizeof(DSI) - 1)
#define DSI_ISK_LEN (sizeof(DSI_ISK) - 1)
#define DSI_MAC_LEN (sizeof(DSI_MAC) - 1)

#define HASH_BLOCK_BYTES 128 // SHA-512 input block size (H.s_in_bytes)
#define LEB128_MAX_BYTES 10

// Encode n as unsigned LEB128 (the length prefix lv_cat uses); returns bytes written
static size_t leb128_encode(uint8_t out[LEB128_MAX_BYTES], size_t n)
{
    size_t len = 0;
    do {
        uint8_t byte = n & 0x7f;
        n >>= 7;
        if (n != 0) {
            byte |= 0x80;
        }
        out[len++] = byte;
    } while (n != 0 && len < LEB128_MAX_BYTES);
    return len;
}

// Feed one lv_cat item (LEB128 length, then the bytes) into a running SHA-512
static void sha512_update_lv(crypto_hash_sha512_state* st, const uint8_t* data, size_t len)
{
    uint8_t prefix[LEB128_MAX_BYTES];
    crypto_hash_sha512_update(st, prefix, leb128_encode(prefix, len));
    if (len > 0) {
        crypto_hash_sha512_update(st, data, len);
    }
}

// Feed one lv_cat item into a running HMAC-SHA512
static void hmac_update_lv(crypto_auth_hmacsha512_state* st, const uint8_t* data, size_t len)
{
    uint8_t prefix[LEB128_MAX_BYTES];
    crypto_auth_hmacsha512_update(st, prefix, leb128_encode(prefix, len));
    if (len > 0) {
        crypto_auth_hmacsha512_update(st, data, len);
    }
}

int cpace_init(void)
{
    // sodium_init() returns 1 if it already ran, which is fine
    return sodium_init() < 0 ? -1 : 0;
}

int cpace_calculate_generator(uint8_t g[CPACE_POINT_BYTES],
                              const uint8_t* prs, size_t prs_len,
                              const uint8_t* ci, size_t ci_len,
                              const uint8_t* sid, size_t sid_len)
{
    static const uint8_t zeros[HASH_BLOCK_BYTES] = {0};
    uint8_t lenbuf[LEB128_MAX_BYTES];

    // Zero padding pushes PRS into the first hash block on its own:
    // len_zpad = max(0, s_in_bytes - 1 - len(prepend_len(PRS)) - len(prepend_len(DSI)))
    size_t used = leb128_encode(lenbuf, prs_len) + prs_len + leb128_encode(lenbuf, DSI_LEN) + DSI_LEN + 1;
    size_t zpad_len = (used < HASH_BLOCK_BYTES) ? HASH_BLOCK_BYTES - used : 0;

    // gen_str = lv_cat(DSI, PRS, zero_bytes(len_zpad), CI, sid)
    crypto_hash_sha512_state st;
    crypto_hash_sha512_init(&st);
    sha512_update_lv(&st, DSI, DSI_LEN);
    sha512_update_lv(&st, prs, prs_len);
    sha512_update_lv(&st, zeros, zpad_len);
    sha512_update_lv(&st, ci, ci_len);
    sha512_update_lv(&st, sid, sid_len);

    uint8_t h[crypto_hash_sha512_BYTES];
    crypto_hash_sha512_final(&st, h);

    // Map the 64 uniform bytes to a group element (RFC 9496 element derivation)
    int ret = crypto_core_ristretto255_from_hash(g, h);

    sodium_memzero(h, sizeof(h));
    sodium_memzero(&st, sizeof(st));
    return ret == 0 ? 0 : -1;
}

int cpace_share_from_scalar(uint8_t Y[CPACE_POINT_BYTES],
                            const uint8_t y[CPACE_SCALAR_BYTES],
                            const uint8_t g[CPACE_POINT_BYTES])
{
    // libsodium returns -1 if the result is the identity element
    return crypto_scalarmult_ristretto255(Y, y, g) == 0 ? 0 : -1;
}

int cpace_new_share(uint8_t y[CPACE_SCALAR_BYTES], uint8_t Y[CPACE_POINT_BYTES],
                    const uint8_t g[CPACE_POINT_BYTES])
{
    // Uniform non-zero scalar below the group order
    crypto_core_ristretto255_scalar_random(y);
    if (cpace_share_from_scalar(Y, y, g) != 0) {
        sodium_memzero(y, CPACE_SCALAR_BYTES);
        return -1;
    }
    return 0;
}

int cpace_scalar_mult_vfy(uint8_t K[CPACE_POINT_BYTES],
                          const uint8_t y[CPACE_SCALAR_BYTES],
                          const uint8_t peerY[CPACE_POINT_BYTES])
{
    // Fails on a non-canonical/invalid peer encoding and on an identity result
    if (crypto_scalarmult_ristretto255(K, y, peerY) != 0) {
        sodium_memzero(K, CPACE_POINT_BYTES);
        return -1;
    }
    return 0;
}

int cpace_isk_ir(uint8_t isk[CPACE_ISK_BYTES],
                 const uint8_t* sid, size_t sid_len,
                 const uint8_t K[CPACE_POINT_BYTES],
                 const uint8_t Ya[CPACE_POINT_BYTES], const uint8_t* ADa, size_t ADa_len,
                 const uint8_t Yb[CPACE_POINT_BYTES], const uint8_t* ADb, size_t ADb_len)
{
    crypto_hash_sha512_state st;
    crypto_hash_sha512_init(&st);

    // lv_cat(DSI_ISK, sid, K)
    sha512_update_lv(&st, DSI_ISK, DSI_ISK_LEN);
    sha512_update_lv(&st, sid, sid_len);
    sha512_update_lv(&st, K, CPACE_POINT_BYTES);

    // transcript_ir = lv_cat(Ya, ADa) || lv_cat(Yb, ADb)
    sha512_update_lv(&st, Ya, CPACE_POINT_BYTES);
    sha512_update_lv(&st, ADa, ADa_len);
    sha512_update_lv(&st, Yb, CPACE_POINT_BYTES);
    sha512_update_lv(&st, ADb, ADb_len);

    crypto_hash_sha512_final(&st, isk);
    sodium_memzero(&st, sizeof(st));
    return 0;
}

int cpace_confirm_tag(uint8_t tag[CPACE_TAG_BYTES],
                      const uint8_t isk[CPACE_ISK_BYTES],
                      const uint8_t* sid, size_t sid_len,
                      const uint8_t Y[CPACE_POINT_BYTES], const uint8_t* AD, size_t AD_len)
{
    // mac_key = SHA-512("CPaceMac" || sid || ISK), plain concatenation
    uint8_t mac_key[crypto_hash_sha512_BYTES];
    crypto_hash_sha512_state hst;
    crypto_hash_sha512_init(&hst);
    crypto_hash_sha512_update(&hst, DSI_MAC, DSI_MAC_LEN);
    crypto_hash_sha512_update(&hst, sid, sid_len);
    crypto_hash_sha512_update(&hst, isk, CPACE_ISK_BYTES);
    crypto_hash_sha512_final(&hst, mac_key);

    // tag = HMAC-SHA512(mac_key, lv_cat(Y, AD))
    crypto_auth_hmacsha512_state mst;
    crypto_auth_hmacsha512_init(&mst, mac_key, sizeof(mac_key));
    hmac_update_lv(&mst, Y, CPACE_POINT_BYTES);
    hmac_update_lv(&mst, AD, AD_len);
    crypto_auth_hmacsha512_final(&mst, tag);

    sodium_memzero(mac_key, sizeof(mac_key));
    sodium_memzero(&hst, sizeof(hst));
    sodium_memzero(&mst, sizeof(mst));
    return 0;
}

int cpace_tags_equal(const uint8_t a[CPACE_TAG_BYTES], const uint8_t b[CPACE_TAG_BYTES])
{
    return sodium_memcmp(a, b, CPACE_TAG_BYTES) == 0;
}

void cpace_wipe(void* buf, size_t len)
{
    sodium_memzero(buf, len);
}

// ---------------------------------------------------------------------------
// Self test: draft-irtf-cfrg-cpace-20 Appendix B.3 (ristretto255 / SHA-512).
// TV_TA / TV_TB are the section 9.4 confirmation tags for the same inputs,
// computed independently (Python hashlib/hmac); web/src/services/pairing
// tests assert the same values.
// ---------------------------------------------------------------------------
static const uint8_t TV_PRS[] = {
    0x50, 0x61, 0x73, 0x73, 0x77, 0x6f, 0x72, 0x64,
};
static const uint8_t TV_CI[] = {
    0x0b, 0x41, 0x5f, 0x69, 0x6e, 0x69, 0x74, 0x69, 0x61, 0x74, 0x6f, 0x72,
    0x0b, 0x42, 0x5f, 0x72, 0x65, 0x73, 0x70, 0x6f, 0x6e, 0x64, 0x65, 0x72,
};
static const uint8_t TV_SID[] = {
    0x7e, 0x4b, 0x47, 0x91, 0xd6, 0xa8, 0xef, 0x01, 0x9b, 0x93, 0x6c, 0x79,
    0xfb, 0x7f, 0x2c, 0x57,
};
static const uint8_t TV_G[] = {
    0x22, 0x2b, 0x6b, 0x19, 0x5f, 0xe8, 0x4b, 0x16, 0x52, 0xba, 0xdb, 0x6f,
    0x6a, 0x3a, 0xe3, 0xd2, 0x43, 0x41, 0xe7, 0x30, 0x69, 0x67, 0xf0, 0xb8,
    0x11, 0x5b, 0x40, 0xd5, 0x69, 0x8c, 0x7e, 0x56,
};
static const uint8_t TV_YA_SCALAR[] = {
    0xda, 0x3d, 0x23, 0x70, 0x0a, 0x9e, 0x56, 0x99, 0x25, 0x8a, 0xef, 0x94,
    0xdc, 0x06, 0x0d, 0xfd, 0xa5, 0xeb, 0xb6, 0x1f, 0x02, 0xa5, 0xea, 0x77,
    0xfa, 0xd5, 0x3f, 0x4f, 0xf0, 0x97, 0x6d, 0x08,
};
static const uint8_t TV_ADA[] = {
    0x41, 0x44, 0x61,
};
static const uint8_t TV_YA[] = {
    0xd6, 0xba, 0xc4, 0x80, 0xf2, 0xc3, 0x86, 0xc3, 0x94, 0xef, 0xc7, 0xc4,
    0x7a, 0xdb, 0x99, 0x25, 0xdc, 0xd2, 0x63, 0x0b, 0x64, 0xf2, 0x40, 0xc5,
    0x0f, 0x8d, 0x0e, 0xec, 0x48, 0x2b, 0x91, 0x57,
};
static const uint8_t TV_YB_SCALAR[] = {
    0xd2, 0x31, 0x6b, 0x45, 0x47, 0x18, 0xc3, 0x53, 0x62, 0xd8, 0x3d, 0x69,
    0xdf, 0x63, 0x20, 0xf3, 0x85, 0x78, 0xed, 0x59, 0x84, 0x65, 0x14, 0x35,
    0xe2, 0x94, 0x97, 0x62, 0xd9, 0x00, 0xb8, 0x0d,
};
static const uint8_t TV_ADB[] = {
    0x41, 0x44, 0x62,
};
static const uint8_t TV_YB[] = {
    0x3e, 0xa7, 0xe0, 0xb1, 0x95, 0x60, 0xd7, 0xc0, 0xb0, 0xf5, 0x73, 0x4f,
    0x63, 0xb9, 0x55, 0x28, 0x6d, 0xfa, 0x82, 0x32, 0xb5, 0xeb, 0xe6, 0x33,
    0x24, 0xe2, 0xd9, 0xe7, 0x43, 0x3f, 0x72, 0x58,
};
static const uint8_t TV_K[] = {
    0x80, 0xb6, 0x9a, 0x8a, 0x76, 0x45, 0x7a, 0xb6, 0xa4, 0xd7, 0xf8, 0x87,
    0xa4, 0xbf, 0x6b, 0x55, 0xa2, 0xf8, 0x0a, 0xc1, 0x9c, 0x33, 0x3f, 0x91,
    0x7a, 0x05, 0xfc, 0x98, 0x87, 0xc8, 0xb4, 0x0f,
};
static const uint8_t TV_ISK_IR[] = {
    0xb6, 0x9e, 0xff, 0xbf, 0x61, 0xb5, 0x1d, 0x56, 0x40, 0x1c, 0x0f, 0x65,
    0x60, 0x1a, 0xbe, 0x42, 0x8d, 0xe8, 0x20, 0x6f, 0xea, 0xaf, 0x0e, 0x32,
    0x19, 0x88, 0x96, 0xdc, 0xae, 0x7b, 0x35, 0xcd, 0x2b, 0x38, 0x95, 0x0a,
    0x39, 0xdf, 0xd5, 0xd4, 0xa7, 0x91, 0x64, 0x61, 0x4c, 0x29, 0x84, 0xf7,
    0xda, 0xa4, 0x60, 0xb5, 0x88, 0xc1, 0xe8, 0x0c, 0x3f, 0xa2, 0x06, 0x8a,
    0xf7, 0x90, 0x04, 0x47,
};
static const uint8_t TV_TA[] = {
    0x30, 0x47, 0x8d, 0x28, 0xd8, 0x3a, 0xe3, 0xb2, 0x14, 0x29, 0x5e, 0x91,
    0xf4, 0xa3, 0xeb, 0x62, 0x99, 0x9a, 0x8e, 0xd9, 0x45, 0x75, 0x07, 0x5d,
    0xb4, 0xa7, 0xd3, 0xbc, 0x3e, 0x4d, 0x26, 0xf1, 0x6c, 0x51, 0xad, 0xba,
    0x12, 0xdc, 0x77, 0x71, 0x37, 0x26, 0x37, 0xa4, 0x6b, 0x51, 0x34, 0xe0,
    0x93, 0x7c, 0xdd, 0xd7, 0xd8, 0x20, 0xbf, 0xdd, 0x83, 0xbe, 0x33, 0x5e,
    0x33, 0x9e, 0xb5, 0x7a,
};
static const uint8_t TV_TB[] = {
    0xe9, 0x27, 0xa7, 0xda, 0x29, 0x16, 0x76, 0xf8, 0x87, 0x8c, 0xaa, 0xe9,
    0xcb, 0x70, 0x40, 0x7d, 0x2f, 0x14, 0x11, 0x7e, 0x6f, 0x9f, 0xf9, 0xad,
    0xcf, 0xda, 0x79, 0x7c, 0x4b, 0xcf, 0x2b, 0xd2, 0xfe, 0xfd, 0x2c, 0xa3,
    0xf2, 0xdd, 0xcc, 0xe8, 0x1b, 0x73, 0x86, 0x99, 0x6c, 0x89, 0x5b, 0x2f,
    0x35, 0x90, 0x10, 0xcc, 0x92, 0x06, 0x9d, 0x5f, 0xf4, 0xad, 0x49, 0xa9,
    0x77, 0xde, 0x79, 0xa6,
};

int cpace_self_test(void)
{
    uint8_t g[CPACE_POINT_BYTES], Ya[CPACE_POINT_BYTES], Yb[CPACE_POINT_BYTES];
    uint8_t Ka[CPACE_POINT_BYTES], Kb[CPACE_POINT_BYTES];
    uint8_t isk[CPACE_ISK_BYTES], tag[CPACE_TAG_BYTES];

    if (cpace_init() != 0) return 1;

    // Generator from PRS, CI, sid
    if (cpace_calculate_generator(g, TV_PRS, sizeof(TV_PRS), TV_CI, sizeof(TV_CI), TV_SID, sizeof(TV_SID)) != 0) return 2;
    if (memcmp(g, TV_G, sizeof(g)) != 0) return 3;

    // Both shares from the fixed scalars
    if (cpace_share_from_scalar(Ya, TV_YA_SCALAR, g) != 0 || memcmp(Ya, TV_YA, sizeof(Ya)) != 0) return 4;
    if (cpace_share_from_scalar(Yb, TV_YB_SCALAR, g) != 0 || memcmp(Yb, TV_YB, sizeof(Yb)) != 0) return 5;

    // Both sides reach the same K
    if (cpace_scalar_mult_vfy(Ka, TV_YA_SCALAR, Yb) != 0 || memcmp(Ka, TV_K, sizeof(Ka)) != 0) return 6;
    if (cpace_scalar_mult_vfy(Kb, TV_YB_SCALAR, Ya) != 0 || memcmp(Kb, TV_K, sizeof(Kb)) != 0) return 7;

    // ISK, initiator/responder ordering
    cpace_isk_ir(isk, TV_SID, sizeof(TV_SID), Ka, Ya, TV_ADA, sizeof(TV_ADA), Yb, TV_ADB, sizeof(TV_ADB));
    if (memcmp(isk, TV_ISK_IR, sizeof(isk)) != 0) return 8;

    // Confirmation tags
    cpace_confirm_tag(tag, isk, TV_SID, sizeof(TV_SID), Ya, TV_ADA, sizeof(TV_ADA));
    if (!cpace_tags_equal(tag, TV_TA)) return 9;
    cpace_confirm_tag(tag, isk, TV_SID, sizeof(TV_SID), Yb, TV_ADB, sizeof(TV_ADB));
    if (!cpace_tags_equal(tag, TV_TB)) return 10;

    // An all-zero share (the identity encoding) must be rejected
    static const uint8_t identity[CPACE_POINT_BYTES] = {0};
    if (cpace_scalar_mult_vfy(Ka, TV_YA_SCALAR, identity) == 0) return 11;

    return 0;
}
