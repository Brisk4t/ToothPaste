// ToothPaste screen controller: copies the firmware's state onto the GSP scene and
// turns screen buttons into actions. Shared by the device and the simulator backend.
#include "tp_ui.h"

#include <stdbool.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "bundle_gsp.h"

#define REFRESH_MS 200

struct tp_ui {
    esp_gsp_handle_t ui;
    tp_ui_hooks_t hooks;
    void *timer;
    bool applied_once;
    tp_ui_model_t shown; // last model written to the scene, to skip unchanged setters
};

// Per-letter setters of the code boxes
static esp_gsp_err_t (*const code_letter[6])(esp_gsp_handle_t, const char *) = {
    gsp_toothpaste_code_0_set_text, gsp_toothpaste_code_1_set_text,
    gsp_toothpaste_code_2_set_text, gsp_toothpaste_code_3_set_text,
    gsp_toothpaste_code_4_set_text, gsp_toothpaste_code_5_set_text,
};

// Name and value setters of the settings card's rows
static const struct {
    esp_gsp_err_t (*name)(esp_gsp_handle_t, const char *);
    esp_gsp_err_t (*value)(esp_gsp_handle_t, const char *);
} setting_row[TP_UI_SETTING_COUNT] = {
    { gsp_toothpaste_setting_name_0_set_text, gsp_toothpaste_setting_value_0_set_text },
    { gsp_toothpaste_setting_name_1_set_text, gsp_toothpaste_setting_value_1_set_text },
    { gsp_toothpaste_setting_name_2_set_text, gsp_toothpaste_setting_value_2_set_text },
    { gsp_toothpaste_setting_name_3_set_text, gsp_toothpaste_setting_value_3_set_text },
};

// Subtitle under the device name for each status
static const char *status_text(const tp_ui_model_t *model)
{
    switch (model->status) {
    case TP_UI_READY:
        return "Connected \u00b7 session verified";
    case TP_UI_CONNECTED:
        return "Connected \u00b7 not paired";
    case TP_UI_PAIRING:
        return "Pairing mode";
    case TP_UI_CODE:
        return model->code_pairing_name;
    default:
        return "Waiting for a browser to connect";
    }
}

// Set a label only when its text changed since the last refresh
static void set_text_if_changed(struct tp_ui *state, const char *shown, const char *next,
                                esp_gsp_err_t (*setter)(esp_gsp_handle_t, const char *))
{
    if (!state->applied_once || strcmp(shown, next) != 0) {
        setter(state->ui, next);
    }
}

// Show the card border and view matching the status
static void apply_status(struct tp_ui *state, const tp_ui_model_t *next)
{
    esp_gsp_handle_t ui = state->ui;
    const tp_ui_status_t status = next->status;
    const bool pairing = status == TP_UI_PAIRING || status == TP_UI_CODE;

    gsp_toothpaste_card_ready_set_visible(ui, status == TP_UI_READY);
    gsp_toothpaste_card_connected_set_visible(ui, status == TP_UI_CONNECTED);
    gsp_toothpaste_card_pairing_set_visible(ui, pairing);
    gsp_toothpaste_card_disconnected_set_visible(ui, status == TP_UI_DISCONNECTED);

    gsp_toothpaste_idle_view_set_visible(ui, !pairing);
    gsp_toothpaste_secure_view_set_visible(ui, status == TP_UI_PAIRING);
    gsp_toothpaste_code_view_set_visible(ui, status == TP_UI_CODE);

    gsp_toothpaste_status_text_set_text(ui, status_text(next));
}

// Write the model onto the scene, touching only what changed
static void apply_model(struct tp_ui *state, const tp_ui_model_t *next)
{
    tp_ui_model_t *shown = &state->shown;

    if (!state->applied_once || shown->status != next->status) {
        apply_status(state, next);
    }
    set_text_if_changed(state, shown->device_name, next->device_name, gsp_toothpaste_device_name_set_text);

    // Settings card, one row each
    for (int i = 0; i < TP_UI_SETTING_COUNT; i++) {
        set_text_if_changed(state, shown->settings[i].name, next->settings[i].name, setting_row[i].name);
        set_text_if_changed(state, shown->settings[i].value, next->settings[i].value, setting_row[i].value);
    }

    // Code letters, one box each
    if (!state->applied_once || strcmp(shown->code, next->code) != 0) {
        for (int i = 0; i < 6; i++) {
            char letter[2] = { next->code[i] ? next->code[i] : '-', '\0' };
            code_letter[i](state->ui, letter);
        }
    }

    // Countdown, refreshed once a second
    if (!state->applied_once || shown->code_seconds_left != next->code_seconds_left) {
        char expiry[24];
        snprintf(expiry, sizeof(expiry), "Expires in %u:%02u",
                 (unsigned)(next->code_seconds_left / 60), (unsigned)(next->code_seconds_left % 60));
        gsp_toothpaste_code_expiry_set_text(state->ui, expiry);
    }

    *shown = *next;
    state->applied_once = true;
}

// Timer tick on the UI loop: pull the latest state and apply it
static void refresh(esp_gsp_handle_t ui, void *ctx)
{
    (void)ui;
    struct tp_ui *state = ctx;
    tp_ui_model_t next;
    memset(&next, 0, sizeof(next));
    state->hooks.read_model(&next, state->hooks.ctx);
    apply_model(state, &next);
}

// Screen buttons become actions for the firmware
static void on_event(esp_gsp_handle_t ui, const esp_gsp_event_t *event, void *ctx)
{
    (void)ui;
    struct tp_ui *state = ctx;
    if (gsp_toothpaste_event_is_pair(event)) {
        state->hooks.on_action(TP_UI_ACTION_PAIR, state->hooks.ctx);
    }
    else if (gsp_toothpaste_event_is_retype_key(event)) {
        state->hooks.on_action(TP_UI_ACTION_RETYPE, state->hooks.ctx);
    }
    else if (gsp_toothpaste_event_is_cancel_pairing(event) || gsp_toothpaste_event_is_cancel_code(event)) {
        state->hooks.on_action(TP_UI_ACTION_CANCEL, state->hooks.ctx);
    }
}

esp_gsp_err_t tp_ui_create(esp_gsp_handle_t ui, const tp_ui_hooks_t *hooks, tp_ui_handle_t *out_handle)
{
    if (!out_handle) {
        return ESP_GSP_ERR_INVALID_ARG;
    }
    *out_handle = NULL;
    if (!ui || !hooks || !hooks->read_model || !hooks->on_action) {
        return ESP_GSP_ERR_INVALID_ARG;
    }
    struct tp_ui *state = calloc(1, sizeof(*state));
    if (!state) {
        return ESP_GSP_ERR_NO_MEM;
    }
    state->ui = ui;
    state->hooks = *hooks;

    // Show the current state before dispatch starts, then keep it fresh
    refresh(ui, state);
    state->timer = esp_gsp_timer_create(ui, REFRESH_MS, refresh, state);
    if (!state->timer) {
        free(state);
        return ESP_GSP_ERR_NO_MEM;
    }
    esp_gsp_err_t err = esp_gsp_on_event(ui, on_event, state);
    if (err != ESP_GSP_OK) {
        esp_gsp_timer_delete(ui, state->timer);
        free(state);
        return err;
    }
    *out_handle = state;
    return ESP_GSP_OK;
}

esp_gsp_err_t tp_ui_destroy(tp_ui_handle_t *handle)
{
    if (!handle) {
        return ESP_GSP_ERR_INVALID_ARG;
    }
    struct tp_ui *state = *handle;
    if (!state) {
        return ESP_GSP_OK;
    }
    esp_gsp_err_t err = esp_gsp_on_event(state->ui, NULL, NULL);
    if (err != ESP_GSP_OK) {
        return err;
    }
    err = esp_gsp_timer_delete(state->ui, state->timer);
    if (err != ESP_GSP_OK) {
        return err;
    }
    free(state);
    *handle = NULL;
    return ESP_GSP_OK;
}
