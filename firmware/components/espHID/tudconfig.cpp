#include "sdkconfig.h"
#include "tinyusb.h"
#include "tinyusb_default_config.h"
#include "class/hid/hid_device.h"
#include "esp_log.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "driver/gpio.h"



static const char *TAG = "hid_keyboard";




uint8_t const desc_boot_keyboard[] =
{
  TUD_HID_REPORT_DESC_KEYBOARD()
};

uint8_t const desc_boot_mouse[] =
{
    //TUD_HID_REPORT_DESC_KEYBOARD( HID_REPORT_ID(1         )),
    TUD_HID_REPORT_DESC_MOUSE   (),
};

uint8_t const desc_consumerControl[] =
{
    //TUD_HID_REPORT_DESC_KEYBOARD( HID_REPORT_ID(1         )),
      TUD_HID_REPORT_DESC_CONSUMER(),
};

uint8_t const desc_systemControl[] =
{
    //TUD_HID_REPORT_DESC_KEYBOARD( HID_REPORT_ID(1         )),
      TUD_HID_REPORT_DESC_SYSTEM_CONTROL(),
};


const char *hid_string_descriptor[7] = {
    // array of pointer to string descriptors
    (char[]){0x09, 0x04},     // 0: is supported language is English (0x0409)
    "Brisk4t",                // 1: Manufacturer
    "ToothPaste Receiver",    // 2: Product
    "8008135",                // 3: Serials, should use chip ID
    "ToothPaste Boot Keyboard",   // 4: HID
    "ToothPaste Boot Mouse",      // 5: HID
    "ToothPaste Generic Input",   // 6: HID
};

tusb_desc_device_t const desc_device =
{
    .bLength            = sizeof(tusb_desc_device_t),
    .bDescriptorType    = TUSB_DESC_DEVICE,
    .bcdUSB             = 0x0200,
    .bDeviceClass       = 0x00,
    .bDeviceSubClass    = 0x00,
    .bDeviceProtocol    = 0x00,
    .bMaxPacketSize0    = CFG_TUD_ENDPOINT0_SIZE,

    .idVendor           = 0xCafe,
    .idProduct          = 0x0001,
    .bcdDevice          = 0x0100,

    .iManufacturer      = 0x01,
    .iProduct           = 0x02,
    .iSerialNumber      = 0x03,

    .bNumConfigurations = 0x01
};

// HID interfaces: keyboard (boot), mouse (boot), consumer control
#define USB_ITF_COUNT       3
#define HID_EP_BASE         0x81
#define TUSB_DESC_TOTAL_LEN (TUD_CONFIG_DESC_LEN + USB_ITF_COUNT * TUD_HID_DESC_LEN)

#define HID_DESCRIPTORS \
    TUD_HID_DESCRIPTOR(0, 4, HID_ITF_PROTOCOL_KEYBOARD, sizeof(desc_boot_keyboard), HID_EP_BASE + 0, 64, 1), \
    TUD_HID_DESCRIPTOR(1, 5, HID_ITF_PROTOCOL_MOUSE, sizeof(desc_boot_mouse), HID_EP_BASE + 1, 64, 1), \
    TUD_HID_DESCRIPTOR(2, 6, HID_ITF_PROTOCOL_NONE, sizeof(desc_consumerControl), HID_EP_BASE + 2, 64, 1),

// Configuration number, interface count, string index, total length, attribute, power in mA
static uint8_t fs_configuration_descriptor[] = {
    TUD_CONFIG_DESCRIPTOR(1, USB_ITF_COUNT, 0, TUSB_DESC_TOTAL_LEN, TUSB_DESC_CONFIG_ATT_REMOTE_WAKEUP, 500),
    HID_DESCRIPTORS
};

#if TUD_OPT_HIGH_SPEED
// Same interfaces at high speed (the S31's only USB port); intervals are re-encoded below
static uint8_t hs_configuration_descriptor[] = {
    TUD_CONFIG_DESCRIPTOR(1, USB_ITF_COUNT, 0, TUSB_DESC_TOTAL_LEN, TUSB_DESC_CONFIG_ATT_REMOTE_WAKEUP, 500),
    HID_DESCRIPTORS
};
#endif

// Send a test keyboard string without the keyboard library
void sendTestString()
{
    // HID keyboard interface index
    const uint8_t ITF = 0; // usually 0 for the first HID interface

    // Report ID (0 if not used)
    const uint8_t REPORT_ID = 0;

    // HID 6-key report array: [modifier, reserved, key1..key6]
    uint8_t report[8];

    // Clear report
    memset(report, 0, sizeof(report));

    // "t e s t s t r i n g"
    // Using standard HID keycodes (no modifiers for lowercase letters)
    const uint8_t keys[] = {
        HID_KEY_T, HID_KEY_E, HID_KEY_S, HID_KEY_T,
        HID_KEY_S, HID_KEY_T, HID_KEY_R, HID_KEY_I,
        HID_KEY_N, HID_KEY_G
    };

    for (size_t i = 0; i < sizeof(keys); i++)
    {
        // Wait until HID is ready
        while (!tud_hid_ready()) {
            tud_task();
            vTaskDelay(pdMS_TO_TICKS(1));
        }

        // Press key
        memset(report, 0, sizeof(report));
        report[2] = keys[i];
        tud_hid_n_report(ITF, REPORT_ID, report, sizeof(report));

        // Give the host a chance to process
        vTaskDelay(pdMS_TO_TICKS(10));

        // Release key
        memset(report, 0, sizeof(report));
        tud_hid_n_report(ITF, REPORT_ID, report, sizeof(report));

        vTaskDelay(pdMS_TO_TICKS(5));
    }
}

// Endpoint polling interval in ms (1 ms = 1000 Hz); set before hidSetup()
static uint8_t usbPollIntervalMs = 1;

void setUsbPollInterval(uint8_t intervalMs)
{
    usbPollIntervalMs = (intervalMs == 0) ? 1 : intervalMs;
}

// bInterval for a polling interval: milliseconds at full speed; at high speed
// 2^(bInterval-1) microframes of 125 us, so 1 ms = 4, 2 ms = 5, 4 ms = 6, 8 ms = 7
static uint8_t encodeInterval(uint8_t intervalMs, bool highSpeed)
{
    if (!highSpeed) {
        return intervalMs;
    }
    uint8_t exponent = 4;
    while (exponent < 16 && (1u << (exponent - 4)) < intervalMs) {
        exponent++;
    }
    return exponent;
}

// Write the polling interval into every HID endpoint descriptor
static void applyPollInterval(uint8_t* desc, size_t len, bool highSpeed)
{
    size_t i = 0;
    while (i + 1 < len && desc[i] != 0) {
        if (desc[i + 1] == TUSB_DESC_ENDPOINT && i + 6 < len) {
            uint8_t ep = desc[i + 2];
            if (ep >= HID_EP_BASE && ep < HID_EP_BASE + 3) {
                desc[i + 6] = encodeInterval(usbPollIntervalMs, highSpeed);
            }
        }
        i += desc[i];
    }
}

static void preparePollIntervals()
{
    applyPollInterval(fs_configuration_descriptor, sizeof(fs_configuration_descriptor), false);
#if TUD_OPT_HIGH_SPEED
    applyPollInterval(hs_configuration_descriptor, sizeof(hs_configuration_descriptor), true);
#endif
    ESP_LOGI(TAG, "USB polling interval %u ms", usbPollIntervalMs);
}

void tudsetup()
{
    preparePollIntervals();

    tinyusb_config_t tusb_cfg = TINYUSB_DEFAULT_CONFIG();
    tusb_cfg.descriptor.device = &desc_device;
    tusb_cfg.descriptor.string = hid_string_descriptor;
    tusb_cfg.descriptor.string_count = sizeof(hid_string_descriptor) / sizeof(hid_string_descriptor[0]);
    tusb_cfg.descriptor.full_speed_config = fs_configuration_descriptor;
#if TUD_OPT_HIGH_SPEED
    tusb_cfg.descriptor.high_speed_config = hs_configuration_descriptor;
#endif

    ESP_ERROR_CHECK(tinyusb_driver_install(&tusb_cfg));
    ESP_LOGI(TAG, "USB initialization DONE");
}


/********* TinyUSB HID callbacks ***************/

// Invoked when received GET HID REPORT DESCRIPTOR request
// Application return pointer to descriptor, whose contents must exist long enough for transfer to complete
// uint8_t const * tud_descriptor_configuration_cb(uint8_t instance)
// {
//   (void) instance; // for multiple configurations
//   return hid_configuration_descriptor;
// }

// Invoked when received GET_REPORT control request
// Application must fill buffer report's content and return its length.
// Return zero will cause the stack to STALL request
uint16_t tud_hid_get_report_cb(uint8_t instance, uint8_t report_id, hid_report_type_t report_type, uint8_t *buffer, uint16_t reqlen)
{
    (void) instance;
    (void) report_id;
    (void) report_type;
    (void) buffer;
    (void) reqlen;

    return 0;
}

uint8_t const * tud_hid_descriptor_report_cb(uint8_t itf)
{
  if (itf == 0)
  {
    return desc_boot_keyboard;
  }
  else if (itf == 1)
  {
    return desc_boot_mouse;
  }
  else if (itf == 2)
  {
    return desc_consumerControl;
  }
  // else if (itf == 3)
  // {
  //   return desc_systemControl;
  // }

  return NULL;
}

// Invoked when received SET_REPORT control request or
// received data on OUT endpoint ( Report ID = 0, Type = 0 )
void tud_hid_set_report_cb(uint8_t instance, uint8_t report_id, hid_report_type_t report_type, uint8_t const *buffer, uint16_t bufsize)
{
}


