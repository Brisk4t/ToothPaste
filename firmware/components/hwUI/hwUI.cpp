#ifndef HWUI_H
#define HWUI_H
#include "hwUI.h"
#include "esp_log.h"
#include "esp_timer.h"
#include "driver/gpio.h"
#include <freertos/FreeRTOS.h>
#include <freertos/task.h>

static const char* TAG = "HWUI";

// Button levels (pulled up, so pressed reads low)
static constexpr int HIGH = 1;
static constexpr int LOW  = 0;

// Milliseconds since boot, as Arduino's millis() did
static inline unsigned long millis() { return (unsigned long)(esp_timer_get_time() / 1000); }


// Button handling code for one-button interface
// Credit: Jeff Saltzman
// https://forum.arduino.cc/t/adding-a-double-click-case-statement/283504/3

// Button timing variables
static int debounce = 10;          // ms debounce period to prevent flickering when pressing or releasing the button
static int DCgap = 280;            // max ms between clicks for a double click event
static int holdTime = 10000;       // ms hold period: how long to wait for press+hold event

// Button variables
static bool buttonVal = HIGH;   // value read from button
static bool buttonLast = HIGH;  // buffered value of the button's previous state
static bool DCwaiting = false;  // whether we're waiting for a double click (down)
static bool DConUp = false;     // whether to register a double click on next release, or whether to wait and click
static bool singleOK = true;    // whether it's OK to do a single click
static long downTime = -1;         // time the button was pressed down
static long upTime = -1;           // time the button was released
static bool ignoreUp = false;   // whether to ignore the button release because the click+hold was triggered
static bool waitForUp = false;       // when held, whether to wait for the up event
static bool holdEventPast = false;   // whether or not the hold event happened already

// Registered callbacks indexed by ButtonEvent enum value
static constexpr int NUM_EVENTS = 4;
static ButtonCallback s_callbacks[NUM_EVENTS];

void registerButtonCallback(ButtonEvent event, ButtonCallback cb) {
    s_callbacks[static_cast<int>(event)] = std::move(cb);
}

// Polls the button state machine; returns event id (1=single, 2=hold, 3=double-click, 4=press) or 0
static int pollButton() {
    int event = 0;
    buttonVal = gpio_get_level((gpio_num_t)buttonPin);

    // Button pressed
    if (buttonVal == LOW && buttonLast == HIGH && (millis() - upTime) > debounce){ // If the button was pressed and the last state was released{
        event = 4; // event 4 is a press
        downTime = millis(); // Button pressed down duration
        ignoreUp = false; // Reset ignoreUp flag
        waitForUp = false; // Reset waitForUp flag
        singleOK = true; // Allow single click events
        holdEventPast = false;

        // Is the next event the second click of a double click?
        if ((millis()-upTime) < DCgap && DConUp == false && DCwaiting == true)
            DConUp = true;
        else
            DConUp = false;

    DCwaiting = false; // The double click timer has elapsed, so reset the waiting state
    }

   // Button released
   else if (buttonVal == HIGH && buttonLast == LOW && (millis() - downTime) > debounce)
   {
       if (not ignoreUp)
       {
           upTime = millis();
           if (DConUp == false) DCwaiting = true;
       }
   }

   // Test for normal click event: DCgap expired
   if ( buttonVal == HIGH && (millis()-upTime) >= DCgap && DCwaiting == true && DConUp == false && singleOK == true && event != 2)
   {
       event = 1; // event 1 is a single click
       DCwaiting = false;
   }

   // Button hold
   if (buttonVal == LOW && (millis() - downTime) >= holdTime) {
       if (not holdEventPast)
       {
           event = 2; // event 2 is a hold
           waitForUp = true;
           ignoreUp = true;
           DConUp = false;
           DCwaiting = false;
           holdEventPast = true;
       }

   }
   buttonLast = buttonVal;
   return event;
}

// Invokes the registered callback for the given raw event id, if any
static void dispatchEvent(int rawEvent) {
    int idx = rawEvent - 1;
    if (idx >= 0 && idx < NUM_EVENTS && s_callbacks[idx]) {
        s_callbacks[idx]();
    }
}

void hwUIBegin() {
    xTaskCreate(hwUITask, "hwUI", 8192, nullptr, 5, nullptr);
}

void hwUITask(void* arg) {
    // Set button pin as input with pull-up resistor
    gpio_config_t cfg = {};
    cfg.pin_bit_mask = 1ULL << buttonPin;
    cfg.mode = GPIO_MODE_INPUT;
    cfg.pull_up_en = GPIO_PULLUP_ENABLE;
    cfg.pull_down_en = GPIO_PULLDOWN_DISABLE;
    cfg.intr_type = GPIO_INTR_DISABLE;
    gpio_config(&cfg);
    while (true) {
        int event = pollButton();
        if (event > 0) {
            dispatchEvent(event);
        }
        vTaskDelay(10 / portTICK_PERIOD_MS);
    }
}

#endif // HWUI_H
