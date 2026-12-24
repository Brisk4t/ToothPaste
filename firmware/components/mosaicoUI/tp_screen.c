// Device-side screen startup, following the mosaico-tools hello_world template
#include "tp_screen.h"

#include "esp_check.h"
#include "esp_log.h"
#include "iris_screen_mirror.h"
#include "ui_bundle.h"

static const char *TAG = "tp_screen";

// Log which startup step failed and pass its error on
static esp_err_t fail_step(const char *step, esp_err_t err)
{
    ESP_LOGE(TAG, "%s failed (%s)", step, esp_err_to_name(err));
    return err;
}

// Kept until reboot: GSP holds the controller as its callback context
static esp_gsp_handle_t screen_ui;
static tp_ui_handle_t screen_controller;

esp_err_t tp_screen_start(const tp_ui_hooks_t *hooks)
{
    // The scene lives in the ui_apps partition, installed with the app
    esp_gsp_config_t config;
    esp_err_t err = ui_bundle_open(&config);
    if (err != ESP_OK) {
        return fail_step("bundle", err);
    }

    esp_gsp_esp_lcd_config_t display;
    err = tp_display_init(&display);
    if (err != ESP_OK) {
        return fail_step("display", err);
    }

    // Screen mirroring lets Mosaico's tools capture the screen over Iris
    err = iris_screen_mirror_init();
    if (err != ESP_OK) {
        return fail_step("mirror", err);
    }
    err = esp_gsp_esp_lcd_start(&config, &display, &screen_ui);
    if (err != ESP_OK) {
        return fail_step("gsp", err);
    }
    err = iris_screen_mirror_attach(screen_ui);
    if (err != ESP_OK) {
        return fail_step("attach", err);
    }

    const esp_gsp_err_t gsp_err = tp_ui_create(screen_ui, hooks, &screen_controller);
    if (gsp_err != ESP_GSP_OK) {
        return fail_step("ui", (esp_err_t)gsp_err);
    }

    // Without the timeout the screen just stays on
    err = tp_power_start(screen_ui);
    if (err != ESP_OK) {
        ESP_LOGW(TAG, "screen timeout unavailable (%s)", esp_err_to_name(err));
    }
    return ESP_OK;
}
