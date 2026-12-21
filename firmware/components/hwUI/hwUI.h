#pragma once

#include <functional>

#include "sdkconfig.h"

#define buttonPin CONFIG_TOOTHPASTE_BUTTON_PIN

enum class ButtonEvent {
    SINGLE_PRESS = 0,
    HOLD         = 1,
    DOUBLE_CLICK = 2,
};

using ButtonCallback = std::function<void()>;

// Register a callback to fire when the given button event occurs.
// Call before starting hwUITask. Passing nullptr clears the callback.
void registerButtonCallback(ButtonEvent event, ButtonCallback cb);

// Starts the hwUI FreeRTOS task. Call after registering all callbacks.
void hwUIBegin();

void hwUITask(void* arg);
