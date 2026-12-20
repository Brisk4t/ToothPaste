#ifndef NEOPIXELRMT_H
#define NEOPIXELRMT_H

#include "Colors.h" // Import the RGB struct and Colors namespace
#include "driver/gpio.h"
#include "driver/rmt_tx.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"



class NeoPixelRMT {
public:
    explicit NeoPixelRMT(gpio_num_t pin); 


    // Basic RGB LED functions
    void begin();
    void show();

    // Set the color of the LED wihout call to show()
    void setColor(uint8_t r, uint8_t g, uint8_t b);
    void setColor(const RGB& color);
    
    // Set the color of the LED and call show()
    void set(uint8_t r, uint8_t g, uint8_t b);
    void set(const RGB& color);

    // Blinking functions
    void blinkStart(int intervalMs, uint8_t r, uint8_t g, uint8_t b);
    void blinkStart(int intervalMs, const RGB& color);
    void blinkEnd();
    void blinkUpdate();    // Call this repeatedly in loop()
    bool isBlinking() { return blinking; }

    // Scale every color by percent (0-100); re-shows the current color
    void setBrightness(uint8_t percent);

private:
    rmt_symbol_word_t led_data[24]; // one RMT symbol per bit, GRB order
    gpio_num_t dataPin;
    rmt_channel_handle_t channel = nullptr;
    rmt_encoder_handle_t encoder = nullptr;
    SemaphoreHandle_t lock = nullptr; // the LED is set from several tasks

    uint8_t brightness = 100;           // percent
    uint8_t lastR = 0, lastG = 0, lastB = 0; // last color asked for, before scaling
    bool started = false;

    uint8_t blinkR, blinkG, blinkB;
    unsigned long blinkInterval;
    unsigned long lastToggle;
    bool ledOn;
    bool blinking;
};

extern NeoPixelRMT led;



#endif // NEOPIXELRMT_H
