// ToothPaste screen controller for the ESP-Mosaico (GSP scene in ui/main.json).
// The same code runs on the device and in Mosaico's simulator (host/).
#pragma once

#include <stdint.h>
#include "esp_gsp.h"

#ifdef __cplusplus
extern "C" {
#endif

// What the device card shows; picks the border colour and which view is visible
typedef enum {
    TP_UI_DISCONNECTED, // no browser connected
    TP_UI_CONNECTED,    // a browser is connected but not paired
    TP_UI_READY,        // paired, session verified
    TP_UI_PAIRING,      // secure pairing: the key is typed on the host
    TP_UI_CODE,         // code pairing (unsecured mode): the 6-letter code is shown
} tp_ui_status_t;

// Everything the screen shows; filled by the firmware (or the simulator)
typedef struct {
    tp_ui_status_t status;
    char device_name[32];
    char pairing[16];       // "Secure" / "Unsecured"
    char poll_rate[16];     // e.g. "1000 Hz"
    char sensitivity[16];   // e.g. "100%"
    char takeover[8];       // "On" / "Off"
    char code[7];           // code pairing only
    uint32_t code_seconds_left;
} tp_ui_model_t;

// Buttons on the screen
typedef enum {
    TP_UI_ACTION_PAIR,   // enter secure pairing, like holding the AI button
    TP_UI_ACTION_RETYPE, // type the pairing key again, like pressing the AI button
    TP_UI_ACTION_CANCEL, // leave pairing (secure or code)
} tp_ui_action_t;

// Both hooks run on the UI loop: they must return quickly and never block
typedef struct {
    void (*read_model)(tp_ui_model_t *out, void *ctx);
    void (*on_action)(tp_ui_action_t action, void *ctx);
    void *ctx;
} tp_ui_hooks_t;

typedef struct tp_ui *tp_ui_handle_t;

// Attach the controller to a started UI; it polls read_model a few times a second
esp_gsp_err_t tp_ui_create(esp_gsp_handle_t ui, const tp_ui_hooks_t *hooks, tp_ui_handle_t *out_handle);

// Detach and free; stop GSP dispatch first
esp_gsp_err_t tp_ui_destroy(tp_ui_handle_t *handle);

#ifdef __cplusplus
}
#endif
