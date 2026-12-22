#include <espHID.h>
#include "esp_log.h"
#include <algorithm>
#include <atomic>

#include "tinyusb.h"
#include "tudconfig.cpp"
#include "IDFHID.h"
#include "IDFHIDKeyboard.h"
#include "IDFHIDMouse.h"
#include "IDFHIDConsumerControl.h"
#include "IDFHIDSystemControl.h"



// Needed to enable CDC if defined
#if ARDUINO_USB_CDC_ON_BOOT
    #include <USBCDC.h>
    USBCDC USBSerial; 
#endif

// RTOS Queue for HID reports
#define MAX_QUEUE_STRING_LEN 256

// Everything typed goes through one queue and one task, so it comes out in order
enum KeyboardItemType : uint8_t {
  KEYBOARD_ITEM_STRING, // type data as text
  KEYBOARD_ITEM_TAP,    // press the 6 key codes in data together, then release them
  KEYBOARD_ITEM_HOLD,   // hold exactly the key codes in data
};

typedef struct {
  char data[MAX_QUEUE_STRING_LEN];
  uint8_t length;
  KeyboardItemType type;
  bool flag; // TAP: slow mode, HOLD: shiftFromLast
} QueueStringItem;

QueueHandle_t reportQueue = xQueueCreate(18, sizeof(QueueStringItem)); // Queue to manage HID inputs

// Held keys are let go when no HeldKeysPacket has arrived for this long
#define HELD_KEYS_TIMEOUT_MS 1000
#define HELD_KEYS_CHECK_MS 50
#define KEY_TAP_QUEUE_WAIT_MS 100

std::atomic<uint32_t> heldKeysSeenAt{0};      // Tick of the last HeldKeysPacket
std::atomic<bool> heldKeysOutOfSync{false};   // The keyboard task may not hold what was last asked for
bool heldReportPending = false;               // The host hasn't taken the latest held keys yet (keyboard task only)

// RTOS Task flags
bool mouseJiggleEnabled = false;
bool keyboardStarted = false;

// Task handle for jiggle task (NULL when not running)
TaskHandle_t jiggleTaskHandle = nullptr;
TaskHandle_t keyboardTaskHandle = nullptr;

// HID Instances
IDFHIDKeyboard keyboard0(0); // Boot Keyboard
IDFHIDMouse mouse(1); // Boot Mouse
IDFHIDConsumerControl control(2); // Consumer Control

void hidSetup()
{
  tudsetup();
  // begin() creates the shared FreeRTOS semaphore used by all HID interfaces.
  // mouse and control share the same semaphore and don't need their own begin() calls,
  // but if they are ever moved to independent semaphores, call begin() on each here.
  keyboard0.begin();
  startKeyboardTask();
}

// Send a string with a delay between each character (crude implementation of alternative polling rates since ESPHID doesn't expose this)
size_t sendStringSlow(const char *str, int delayms) {
  size_t sentCount = 0;

  for (size_t i = 0; str[i] != '\0'; i++) {
    char ch = str[i];

    keyboard0.print(ch);  // Send single character
    //keyboard1.print(ch);  // Send single character

    vTaskDelay(pdMS_TO_TICKS(delayms)); // Delay between characters
    sentCount++;
    keyboard0.releaseAll(); // Release all keys to avoid sticky keys
  }

  return sentCount;
}

// Queue a string to be sent via HID
void sendString(const char *str, bool slowMode)
{
  QueueStringItem item = {};
  item.type = KEYBOARD_ITEM_STRING;
  strncpy(item.data, str, MAX_QUEUE_STRING_LEN - 1);
  xQueueSend(reportQueue, &item, 0);
}

// Queue a string with specified length
void sendString(const char *str, uint8_t stringLen, bool slowMode)
{
  QueueStringItem item = {};
  item.type = KEYBOARD_ITEM_STRING;
  size_t copyLen = stringLen;
  memcpy(item.data, str, copyLen);
  item.data[copyLen] = '\0';
  xQueueSend(reportQueue, &item, 0);
}

// Print a toothpaste_KeyboardPacket's message
void sendString(toothpaste_KeyboardPacket& packet, bool slowMode)
{
  sendString(packet.message, packet.length, slowMode);
}

void stringTest(){
  sendTestString();
}

// Press all the keys in the array together and release them after 50ms (max 6)
// void sendKeycode(uint8_t* keys, bool slowMode) {
//     for(int i=0; i<6; i++){
//       keyboard0.press(keys[i]);
//       // vTaskDelay(pdMS_TO_TICKS(5));
//       //keyboard1.press(keys[i]);
//     }
//     // vTaskDelay(pdMS_TO_TICKS(5));
//     keyboard0.releaseAll();
//     //keyboard1.releaseAll();
// }

// Queue a tap: 6 key codes pressed together, then released
void sendKeycode(uint8_t* encodedKeys, bool slowMode) {
  QueueStringItem item = {};
  item.type = KEYBOARD_ITEM_TAP;
  item.flag = slowMode;
  item.length = 6;
  memcpy(item.data, encodedKeys, item.length);
  xQueueSend(reportQueue, &item, pdMS_TO_TICKS(KEY_TAP_QUEUE_WAIT_MS));
}

// Hold exactly the keys in the packet. The web app repeats the packet while keys are held:
// a repeat only shows it's still there, unless the last change never made it through.
void setHeldKeys(const toothpaste_HeldKeysPacket& packet) {
  static QueueStringItem last = {};

  QueueStringItem item = {};
  item.type = KEYBOARD_ITEM_HOLD;
  item.flag = packet.shiftFromLast;
  item.length = std::min<size_t>(packet.keys.size, sizeof(packet.keys.bytes));
  memcpy(item.data, packet.keys.bytes, item.length);

  heldKeysSeenAt = xTaskGetTickCount();
  bool same = item.length == last.length && item.flag == last.flag && memcmp(item.data, last.data, item.length) == 0;
  if (!heldKeysOutOfSync.exchange(false) && same) {
    return;
  }

  if (xQueueSend(reportQueue, &item, 0) != pdTRUE) {
    heldKeysOutOfSync = true; // Queue full: the next repeat tries again
  }
  last = item;
}

// Make held keys look timed out, so the keyboard task lets go of them at its next check
void releaseHeldKeys() {
  heldKeysSeenAt = xTaskGetTickCount() - pdMS_TO_TICKS(HELD_KEYS_TIMEOUT_MS) - 1;
}

// Move the mouse by dx and dy, with optional left/right click states
void moveMouse(int32_t x, int32_t y, int32_t LClick, int32_t RClick, int32_t wheel){
  
  //Click before moving if the click is in the same report
  if(!(mouse.isPressed(MOUSE_LEFT)) && LClick == 1){
    mouse.press(MOUSE_LEFT);
    
  }
  if(!(mouse.isPressed(MOUSE_RIGHT)) && RClick == 1){
    mouse.press(MOUSE_RIGHT);
  }
  
  // A relative HID report carries int8 deltas: split larger moves into several
  // reports instead of letting the cast wrap (200 would become -56)
  int32_t wheelLeft = std::clamp<int32_t>(wheel, -127, 127);
  do {
    int8_t stepX = (int8_t)std::clamp<int32_t>(x, -127, 127);
    int8_t stepY = (int8_t)std::clamp<int32_t>(y, -127, 127);
    mouse.move(stepX, stepY, (int8_t)wheelLeft, 0);
    x -= stepX;
    y -= stepY;
    wheelLeft = 0; // Wheel goes out once, with the first report
  } while (x != 0 || y != 0);

  // Release after moving the mouse
  if (mouse.isPressed(MOUSE_LEFT) && LClick == 2) {
      mouse.release(MOUSE_LEFT);
  }
  
  if (mouse.isPressed(MOUSE_RIGHT) && RClick == 2) {
      mouse.release(MOUSE_RIGHT);
  }
}

// Press a consumer control key
void consumerControlPress(uint16_t key){
  control.press(key);
  vTaskDelay(pdMS_TO_TICKS(10));
  control.release();

}

// Press a consumer control key
void consumerControlPress(toothpaste_ConsumerControlPacket& controlPacket){
  for (size_t i = 0; i < controlPacket.length; i++) {
    consumerControlPress(controlPacket.code[i]);
  }
  vTaskDelay(pdMS_TO_TICKS(10));
  control.release();

}

// Unpack a mouse packet from a byte array and move the mouse accordingly
void moveMouse(uint8_t* mousePacket) {
    if(!mousePacket) return;

    // First byte = numFrames
    uint8_t numFrames = std::min(mousePacket[0], uint8_t(10));

    // int32 frames start at offset 4 (because of JS padding)
    int32_t* ints = reinterpret_cast<int32_t*>(mousePacket + 3);

    // Move mouse for each frame
    for(uint8_t i = 0; i < numFrames; i++){
        int32_t x = ints[i*2];
        int32_t y = ints[i*2 + 1];
        moveMouse(x, y, 0, 0, 0);
    }

    // Left/right click states come after the frames
    int32_t* clicks = ints + numFrames * 2;
    int32_t LClick = clicks[0];
    int32_t RClick = clicks[1];

    // Handle Click
    moveMouse(0, 0, LClick, RClick, 0);
}

// Unpack a toothpacket_MousePacket and move the mouse accordingly
void moveMouse(toothpaste_MousePacket& mousePacket) {
    // Move mouse for each frame
    for(pb_size_t i = 0; i < mousePacket.frames_count; i++){
        int32_t x = mousePacket.frames[i].x;
        int32_t y = mousePacket.frames[i].y;
        moveMouse(x, y, 0, 0, 0);
    }

    // Left/right click states come after the frames
    int32_t LClick = mousePacket.l_click;
    int32_t RClick = mousePacket.r_click;

    // Handle Click
    moveMouse(0, 0, LClick, RClick, mousePacket.wheel); 
}


// Simple mouse jiggle function to prevent screen sleep
void jiggleMouse(){

  // Use CPU timer ticks for efficient pseudo-random values (no malloc/heavy RNG overhead)
  uint64_t ticks = esp_timer_get_time();
  
  // Generate random offsets from timer ticks: range -3 to 3
  int32_t x = (int32_t)((ticks % 7) - 3);
  int32_t y = (int32_t)(((ticks >> 16) % 7) - 3);
  
  moveMouse(x, y, 0, 0, 0);
  vTaskDelay(pdMS_TO_TICKS(1000));
  moveMouse(-x, -y, 0, 0, 0);
  vTaskDelay(pdMS_TO_TICKS(1000));
}

// ##################### RTOS Tasks + Helpers #################### //

// Type one queued item, then return to the held keys
void runKeyboardItem(QueueStringItem& item)
{
  switch (item.type) {
    case KEYBOARD_ITEM_STRING:
      sendStringSlow(item.data, SLOWMODE_DELAY_MS);
      if (keyboard0.isHolding()) {
        heldReportPending = !keyboard0.sendHeld();
      }
      break;

    case KEYBOARD_ITEM_TAP:
      keyboard0.sendKeycode((uint8_t*)item.data, item.length);
      if (item.flag) {
        vTaskDelay(pdMS_TO_TICKS(SLOWMODE_DELAY_MS));
      }
      heldReportPending = !keyboard0.sendHeld();
      break;

    case KEYBOARD_ITEM_HOLD:
      heldReportPending = !keyboard0.hold((const uint8_t*)item.data, item.length, item.flag);
      break;
  }
}

void keyboardTask(void* params)
{
  QueueStringItem item;
  
  while (keyboardStarted) {
    // Only wake up without input while there are held keys to watch over
    bool watching = keyboard0.isHolding() || heldReportPending;
    TickType_t wait = watching ? pdMS_TO_TICKS(HELD_KEYS_CHECK_MS) : portMAX_DELAY;
    if(xQueueReceive(reportQueue, &item, wait) == pdTRUE){
      runKeyboardItem(item);
    }
    else if (heldReportPending) {
      heldReportPending = !keyboard0.sendHeld(); // A lost release would leave the key stuck
    }

    // The web app went quiet or disconnected. Read the packet time first, so it can't be
    // newer than the current time.
    uint32_t seenAt = heldKeysSeenAt;
    if (keyboard0.isHolding() && (uint32_t)(xTaskGetTickCount() - seenAt) > pdMS_TO_TICKS(HELD_KEYS_TIMEOUT_MS)) {
      ESP_LOGW("HID", "Held keys timed out, releasing");
      heldReportPending = !keyboard0.hold(nullptr, 0, false);
      heldKeysOutOfSync = true; // Press them again if the web app comes back still holding
    }
  }
  // Task exits gracefully when flag is set to false
  vTaskDelete(NULL);  // Delete self
}

// Start the persistent keyboard queue task
void startKeyboardTask()
{
  if (keyboardTaskHandle == nullptr) {
    keyboardStarted = true;  // Set flag before creating task
    xTaskCreatePinnedToCore(
      keyboardTask,
      "KeyboardWorker",
      8096,
      nullptr,
      1,
      &keyboardTaskHandle,
      1
    );
  }
}

// Persistent RTOS task for mouse jiggle
void jiggleTask(void* params)
{
  while (mouseJiggleEnabled) {
    jiggleMouse();
  }
  // Task exits gracefully when flag is set to false
  vTaskDelete(NULL);  // Delete self
}

// Start the jiggle task
void startJiggle()
{
  if (jiggleTaskHandle == nullptr) {
    mouseJiggleEnabled = true;  // Set flag before creating task
    xTaskCreatePinnedToCore(
      jiggleTask,
      "JiggleWorker",
      3072,
      nullptr,
      1,
      &jiggleTaskHandle,
      1
    );
  }
}

// Stop the jiggle task (graceful shutdown)
void stopJiggle()
{
  if (jiggleTaskHandle != nullptr) {
    mouseJiggleEnabled = false;  // Signal task to exit
    // Task will delete itself when it sees the flag is false
    jiggleTaskHandle = nullptr;
  }
}

// ##################### Delay Functions #################### //
// Timer callback must match `void (*)(void *)`
void sendStringCallback(void *arg)
{
  const char *str = static_cast<const char *>(arg);
  sendString(str, true);
}

// Delayed send function to wait before sending a string
void sendStringDelay(void *arg, int delayms){
  esp_timer_create_args_t timer_args = {
      .callback = &sendStringCallback,
      .arg = arg,
      .dispatch_method = ESP_TIMER_TASK,
      .name = "delayedFn"
    };
    esp_timer_handle_t oneShotTimer;
    esp_timer_create(&timer_args, &oneShotTimer);
    esp_timer_start_once(oneShotTimer, delayms*1000); // Delay uses ms
}

//------------------------TINYUSB Callbacks------------------------------//

// Callback triggered by TinyUSB once the HOST consumes the current report
// TODO: Actually use this callback to manage report sending state, for now this blocks forever if the host is not ready


// void tud_hid_report_complete_cb(uint8_t instance, uint8_t const *report, uint16_t len) {
//   ESP_LOGD(TAG, "Report complete callback entered");
//   switch(instance){
//     case 0:
//       // keyboard0.unlock();
//       ESP_LOGI("HID", "Interface 0 report complete");
//       break;

//     case 1:
//       // keyboard0.unlock();
//       ESP_LOGI("HID", "Interface 1 report complete");
//       break;

//     case 2:
//       // control.unlock();
//       ESP_LOGI("HID", "Interface 2 report complete");
//       break;

//     default:
//       break;
//   }
// }
