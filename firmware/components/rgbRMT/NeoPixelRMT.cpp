#include <NeoPixelRMT.h>

NeoPixelRMT led(RGB_LED_PIN); // Create a NeoPixelRMT instance with the default pin
NeoPixelRMT::NeoPixelRMT(gpio_num_t pin) : dataPin(pin) {}

// Initialize the RMT RGB led driver for the specified pin
void NeoPixelRMT::begin() {
  if (!rmtInit(RGB_LED_PIN, RMT_TX_MODE, RMT_MEM_NUM_BLOCKS_1, 10000000)) {
    Serial.println("init sender failed\n");
    return;
  }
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
    //if (rmt) {
          rmtWrite(RGB_LED_PIN, led_data, 24, RMT_WAIT_FOR_EVER);
    //}
}


// Set the color of the LED using r,g,b values and call show()
void NeoPixelRMT::set(uint8_t r, uint8_t g, uint8_t b){
    setColor(r, g, b);
    show();
}

// Set the color of the LED and call show() using RGB struct
void NeoPixelRMT::set(const RGB& color) {
    setColor(color.r, color.g, color.b);
    show();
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