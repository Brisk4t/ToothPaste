// Simulator stand-in for the ToothPaste firmware: a fake device state that the
// screen buttons change, so every view can be previewed. Start in another view with
// TP_SIM_STATE=disconnected|connected|ready|pairing|code.
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

#include "gsp_sim_bridge.h"
#include "tp_ui.h"

#define CODE_LIFETIME_S 120

static struct {
    tp_ui_handle_t controller;
    tp_ui_status_t status;
    tp_ui_status_t before_pairing;
    time_t code_started;
} sim;

// Fill the model the way the firmware would
static void read_model(tp_ui_model_t *out, void *ctx)
{
    (void)ctx;
    out->status = sim.status;
    snprintf(out->device_name, sizeof(out->device_name), "ToothPaste");

    // Placeholders: the real names come from the firmware's settings registry
    snprintf(out->code_pairing_name, sizeof(out->code_pairing_name), "Code pairing setting");
    for (int i = 0; i < TP_UI_SETTING_COUNT; i++) {
        snprintf(out->settings[i].name, sizeof(out->settings[i].name), "Setting name %d", i + 1);
        snprintf(out->settings[i].value, sizeof(out->settings[i].value), "Value %d", i + 1);
    }

    if (sim.status == TP_UI_CODE) {
        long left = CODE_LIFETIME_S - (long)(time(NULL) - sim.code_started);
        if (left <= 0) {
            sim.status = sim.before_pairing; // the code expired
        }
        else {
            snprintf(out->code, sizeof(out->code), "bkdhtx");
            out->code_seconds_left = (uint32_t)left;
        }
    }
}

// Screen buttons change the fake state
static void on_action(tp_ui_action_t action, void *ctx)
{
    (void)ctx;
    switch (action) {
    case TP_UI_ACTION_PAIR:
        sim.before_pairing = sim.status;
        sim.status = TP_UI_PAIRING;
        break;
    case TP_UI_ACTION_RETYPE:
        fprintf(stderr, "toothpaste_backend: retype key\n");
        break;
    case TP_UI_ACTION_CANCEL:
        sim.status = sim.before_pairing;
        break;
    }
}

// Initial view from TP_SIM_STATE, default "ready"
static tp_ui_status_t initial_status(void)
{
    const char *name = getenv("TP_SIM_STATE");
    static const struct { const char *name; tp_ui_status_t status; } states[] = {
        { "disconnected", TP_UI_DISCONNECTED }, { "connected", TP_UI_CONNECTED },
        { "ready", TP_UI_READY }, { "pairing", TP_UI_PAIRING }, { "code", TP_UI_CODE },
    };
    for (size_t i = 0; name && i < sizeof(states) / sizeof(states[0]); i++) {
        if (strcmp(name, states[i].name) == 0) {
            return states[i].status;
        }
    }
    return TP_UI_READY;
}

esp_gsp_err_t gsp_bridge_app_init(esp_gsp_handle_t ui)
{
    sim.status = initial_status();
    sim.before_pairing = TP_UI_READY;
    sim.code_started = time(NULL);
    const tp_ui_hooks_t hooks = { .read_model = read_model, .on_action = on_action, .ctx = NULL };
    return tp_ui_create(ui, &hooks, &sim.controller);
}

void gsp_bridge_app_deinit(esp_gsp_handle_t ui)
{
    (void)ui;
    // The bridge calls deinit after dispatch stops
    if (tp_ui_destroy(&sim.controller) != ESP_GSP_OK) {
        fprintf(stderr, "toothpaste_backend: cleanup failed\n");
    }
}
