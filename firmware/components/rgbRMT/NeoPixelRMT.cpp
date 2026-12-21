#include "sdkconfig.h"
#include <NeoPixelRMT.h>
#include "esp_log.h"
#include "esp_timer.h"

static const char* TAG = "LED";

// RMT tick: 10 MHz, so symbol durations below are in 100 ns units
static constexpr uint32_t RMT_RESOLUTION_HZ = 10 * 1000 * 1000;

// Milliseconds since boot, as Arduino's millis() did
static inline unsigned long millis() { return (unsigned long)(esp_timer_get_time() / 1000); }

NeoPixelRMT led(RGB_LED_PIN); // Create a NeoPixelRMT instance with the default pin
NeoPixelRMT::NeoPixelRMT(gpio_num_t pin) : dataPin(pin) {}

// Initialize the RMT RGB led driver for the specified pin
void NeoPixelRMT::begin() {
#if !CONFIG_TOOTHPASTE_RGB_LED
  return; // no LED on this board: every call below becomes a no-op
#endif
  rmt_tx_channel_config_t chanCfg = {};
  chanCfg.gpio_num = dataPin;
  chanCfg.clk_src = RMT_CLK_SRC_DEFAULT;
  chanCfg.resolution_hz = RMT_RESOLUTION_HZ;
  chanCfg.mem_block_symbols = 48; // one memory block, enough for a 24-bit frame
  chanCfg.trans_queue_depth = 4;
  if (rmt_new_tx_channel(&chanCfg, &channel) != ESP_OK) {
    ESP_LOGE(TAG, "RMT channel init failed");
    return;
  }

  // The symbols are built by hand, so they're just copied out
  rmt_copy_encoder_config_t encCfg = {};
  if (rmt_new_copy_encoder(&encCfg, &encoder) != ESP_OK || rmt_enable(channel) != ESP_OK) {
    ESP_LOGE(TAG, "RMT encoder init failed");
    return;
  }

  lock = xSemaphoreCreateMutex();
  started = true;
}

// Change brightness and redraw the current color with it
void NeoPixelRMT::setBrightness(uint8_t percent) {
    brightness = (percent > 100) ? 100 : percent;
    if (started) {
        set(lastR, lastG, lastB);
    }
}

// Set the color of the LED using r,g,b values without calling show()
void NeoPixelRMT::setColor(uint8_t r, uint8_t g, uint8_t b) {
    lastR = r;
    lastG = g;
    lastB = b;

    // Apply brightness, then send in GRB order
    r = (uint16_t)r * brightness / 100;
    g = (uint16_t)g * brightness / 100;
    b = (uint16_t)b * brightness / 100;
    uint8_t color[3] = {g, r, b};
    int idx = 0;
    for (int col = 0; col < 3; col++) {
        for (int bit = 0; bit < 8; bit++) {
            bool bitVal = color[col] & (1 << (7 - bit));
            led_data[idx].level0 = 1;
            led_data[idx].duration0 = bitVal ? 8 : 4;
            led_data[idx].level1 = 0;
            led_data[idx].duration1 = bitVal ? 4 : 8;
            idx++;
        }
    }
}

// Set the color of the LED using struct without calling show()
void NeoPixelRMT::setColor(const RGB& color) {
    setColor(color.r, color.g, color.b);
}

// Write LED data to RMT
void NeoPixelRMT::show() {
    if (!started) {
        return;
    }
    rmt_transmit_config_t txCfg = {};
    rmt_transmit(channel, encoder, led_data, sizeof(led_data), &txCfg);
    rmt_tx_wait_all_done(channel, -1); // led_data is reused for the next frame
}


// Set the color of the LED using r,g,b values and call show()
void NeoPixelRMT::set(uint8_t r, uint8_t g, uint8_t b){
    if (lock != nullptr) {
        xSemaphoreTake(lock, portMAX_DELAY);
    }
    setColor(r, g, b);
    show();
    if (lock != nullptr) {
        xSemaphoreGive(lock);
    }
}

// Set the color of the LED and call show() using RGB struct
void NeoPixelRMT::set(const RGB& color) {
    set(color.r, color.g, color.b);
}

// Start blinking with r,g,b values
void NeoPixelRMT::blinkStart(int intervalMs, uint8_t r, uint8_t g, uint8_t b) {
    blinkInterval = intervalMs;
    blinkR = r;
    blinkG = g;
    blinkB = b;
    lastToggle = millis();
    ledOn = false;
    blinking = true;
    set(0, 0, 0); // Start with LED off
}

// Start blinking with defined RGB color
void NeoPixelRMT::blinkStart(int intervalMs, const RGB& color) {
    blinkStart(intervalMs, color.r, color.g, color.b);
}

// Stop blinking
void NeoPixelRMT::blinkEnd() {
    blinking = false;
    //set(0, 0, 0); // Turn LED off when stopping blink
}

// Update the blink state using millis()
void NeoPixelRMT::blinkUpdate() {
    if (!blinking) return;

    unsigned long now = millis();
    if (now - lastToggle >= (unsigned long)blinkInterval) {
        lastToggle = now;
        ledOn = !ledOn;
        if (ledOn) {
            set(blinkR, blinkG, blinkB);
        } else {
            set(0, 0, 0);
        }
    }
}