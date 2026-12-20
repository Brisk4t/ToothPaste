# CPace PAKE (code pairing) on libsodium's ristretto255
idf_component_register(
    SRCS "cpace.c"
    INCLUDE_DIRS "."
    PRIV_REQUIRES espressif__libsodium
)
