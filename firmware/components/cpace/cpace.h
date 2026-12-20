// CPace balanced PAKE, cipher suite CPACE-RISTR255-SHA512
// (draft-irtf-cfrg-cpace-20), built on libsodium's ristretto255 primitives.
//
// Both sides know a short code (PRS). Each picks a secret scalar, sends a
// share computed from a code-derived generator, and the two end up with the
// same intermediate session key (ISK) only if they used the same code. A
// man-in-the-middle gets one online guess per run; nothing on the wire lets
// anyone test code guesses offline.
//
// Must stay byte-compatible with web/src/services/pairing/cpace.ts.

#ifndef CPACE_H
#define CPACE_H

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#define CPACE_SCALAR_BYTES 32 // ristretto255 scalar, little endian
#define CPACE_POINT_BYTES  32 // encoded ristretto255 element
#define CPACE_ISK_BYTES    64 // SHA-512 output
#define CPACE_TAG_BYTES    64 // HMAC-SHA512 key-confirmation tag

// Initialise libsodium; safe to call more than once. Returns 0 on success.
int cpace_init(void);

// g = ristretto255 map of SHA-512(generator_string(DSI, PRS, CI, sid))
int cpace_calculate_generator(uint8_t g[CPACE_POINT_BYTES],
                              const uint8_t* prs, size_t prs_len,
                              const uint8_t* ci, size_t ci_len,
                              const uint8_t* sid, size_t sid_len);

// Pick a fresh secret scalar y and compute the public share Y = y * g
int cpace_new_share(uint8_t y[CPACE_SCALAR_BYTES], uint8_t Y[CPACE_POINT_BYTES],
                    const uint8_t g[CPACE_POINT_BYTES]);

// Y = y * g for a given scalar (used by the test vectors)
int cpace_share_from_scalar(uint8_t Y[CPACE_POINT_BYTES],
                            const uint8_t y[CPACE_SCALAR_BYTES],
                            const uint8_t g[CPACE_POINT_BYTES]);

// K = y * peerY; fails if peerY is not a valid encoding or K is the identity
int cpace_scalar_mult_vfy(uint8_t K[CPACE_POINT_BYTES],
                          const uint8_t y[CPACE_SCALAR_BYTES],
                          const uint8_t peerY[CPACE_POINT_BYTES]);

// ISK for the initiator/responder setting:
// SHA-512(lv_cat(DSI_ISK, sid, K) || lv_cat(Ya, ADa) || lv_cat(Yb, ADb))
int cpace_isk_ir(uint8_t isk[CPACE_ISK_BYTES],
                 const uint8_t* sid, size_t sid_len,
                 const uint8_t K[CPACE_POINT_BYTES],
                 const uint8_t Ya[CPACE_POINT_BYTES], const uint8_t* ADa, size_t ADa_len,
                 const uint8_t Yb[CPACE_POINT_BYTES], const uint8_t* ADb, size_t ADb_len);

// Explicit key confirmation (draft section 9.4):
// mac_key = SHA-512("CPaceMac" || sid || ISK), tag = HMAC-SHA512(mac_key, lv_cat(Y, AD))
// Each side tags the message it sent: Ta over (Ya, ADa), Tb over (Yb, ADb).
int cpace_confirm_tag(uint8_t tag[CPACE_TAG_BYTES],
                      const uint8_t isk[CPACE_ISK_BYTES],
                      const uint8_t* sid, size_t sid_len,
                      const uint8_t Y[CPACE_POINT_BYTES], const uint8_t* AD, size_t AD_len);

// Constant-time comparison of two tags; returns 1 if equal
int cpace_tags_equal(const uint8_t a[CPACE_TAG_BYTES], const uint8_t b[CPACE_TAG_BYTES]);

// Wipe secret material
void cpace_wipe(void* buf, size_t len);

// Check this build against the draft-20 Appendix B.3 test vectors plus the
// confirmation-tag vectors shared with the web tests. Returns 0 if all pass.
int cpace_self_test(void);

#ifdef __cplusplus
}
#endif

#endif // CPACE_H
