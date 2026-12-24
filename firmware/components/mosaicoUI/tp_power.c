// Dims the screen when it hasn't been used for a while, and brings it back on a wake
#include "tp_screen.h"

#include <stdatomic.h>
#include <stdbool.h>

#include "bsp/esp_mosaico.h"
#include "esp_log.h"
#include "esp_timer.h"
#include "tp_vibe_prefs.h"

static const char *TAG = "tp_power";

#define DIM_PERCENT 5 // brightness while dimmed; 0 is black
#define TICK_MS 100

static atomic_uint last_use_ms; // written by any task

// Used only on the GSP render task, which owns the panel
static uint32_t timeout_ms; // 0 keeps the screen on
static int awake_percent;
static bool dimmed;
static bool waking_touch; // the current touch started on a dimmed screen

static uint32_t now_ms(void)
{
    return (uint32_t)(esp_timer_get_time() / 1000);
}

void tp_screen_wake(void)
{
    atomic_store(&last_use_ms, now_ms());
}

// Timer tick: switch the brightness when the screen should dim or wake
static void tick(esp_gsp_handle_t ui, void *ctx)
{
    (void)ui;
    (void)ctx;
    const uint32_t last = atomic_load(&last_use_ms); // read before the clock, so it's never ahead of it
    const bool dim = timeout_ms != 0 && now_ms() - last >= timeout_ms;
    if (dim != dimmed && bsp_display_brightness_set(dim ? DIM_PERCENT : awake_percent) == ESP_OK) {
        dimmed = dim;
    }
}

// Touches keep the screen awake. One that wakes it never reaches the buttons.
static bool on_touch(esp_gsp_handle_t ui, int32_t x, int32_t y, bool pressed, void *ctx)
{
    (void)ui;
    (void)x;
    (void)y;
    (void)ctx;
    if (pressed) {
        waking_touch |= dimmed;
        tp_screen_wake();
        return waking_touch;
    }

    // Lifting the finger ends the waking touch
    const bool consumed = waking_touch;
    waking_touch = false;
    return consumed;
}

esp_err_t tp_power_start(esp_gsp_handle_t ui)
{
    awake_percent = tp_vibe_brightness_percent();
    timeout_ms = tp_vibe_screen_timeout_s() * 1000;
    ESP_LOGI(TAG, "Screen timeout %u s", (unsigned)(timeout_ms / 1000));
    tp_screen_wake();

    const esp_gsp_err_t err = esp_gsp_set_input_interceptor(ui, on_touch, NULL);
    if (err != ESP_GSP_OK) {
        return (esp_err_t)err;
    }
    return esp_gsp_timer_create(ui, TICK_MS, tick, NULL) != NULL ? ESP_OK : ESP_ERR_NO_MEM;
}
