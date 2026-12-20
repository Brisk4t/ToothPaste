// Settings over BLE: the web app asks for each setting's descriptor by index,
// and changes values by id. Replies are SettingsResponse protobufs encrypted
// with the session key, sent as SETTINGS response notifications.

#include "ble.h"
#include "settings.h"

#include "pb_encode.h"

static const char* TAG = "BLE_SETTINGS";

// Fill a descriptor message from a registry entry
static void describe(const SettingDef* def, toothpaste_SettingDescriptor* out)
{
    out->id = def->id;
    switch (def->type) {
        case SettingType::BOOL: out->type = toothpaste_SettingDescriptor_Type_BOOL; break;
        case SettingType::INT:  out->type = toothpaste_SettingDescriptor_Type_INT;  break;
        case SettingType::ENUM: out->type = toothpaste_SettingDescriptor_Type_ENUM; break;
        case SettingType::ACTION: out->type = toothpaste_SettingDescriptor_Type_ACTION; break;
    }
    strlcpy(out->label, def->label, sizeof(out->label));
    strlcpy(out->description, def->description, sizeof(out->description));
    strlcpy(out->group, def->group, sizeof(out->group));
    strlcpy(out->unit, def->unit, sizeof(out->unit));
    out->min = def->min;
    out->max = def->max;
    out->step = def->step;
    out->defaultValue = def->defaultValue;
    out->restartRequired = (def->flags & SETTING_RESTART_REQUIRED) != 0;
    out->appliedByWeb = (def->flags & SETTING_APPLIED_BY_WEB) != 0;
    out->confirm = (def->flags & SETTING_CONFIRM) != 0;

    // ENUM option labels
    size_t n = settingsOptionCount(def);
    size_t maxOptions = sizeof(out->options) / sizeof(out->options[0]);
    out->options_count = (n < maxOptions) ? n : maxOptions;
    for (size_t i = 0; i < out->options_count; i++) {
        strlcpy(out->options[i], def->options[i], sizeof(out->options[i]));
    }
}

// Encrypt a SettingsResponse and notify it
static void sendSettingsResponse(const toothpaste_SettingsResponse& response, SecureSession* session)
{
    // iv || ciphertext || tag must fit encryptedPayload
    constexpr size_t MAX_PLAINTEXT = sizeof(toothpaste_ResponsePacket{}.encryptedPayload.bytes) - SecureSession::IV_SIZE - SecureSession::TAG_SIZE;

    uint8_t plaintext[toothpaste_SettingsResponse_size];
    pb_ostream_t stream = pb_ostream_from_buffer(plaintext, sizeof(plaintext));
    if (!pb_encode(&stream, toothpaste_SettingsResponse_fields, &response)) {
        ESP_LOGE(TAG, "Encoding settings response failed: %s", PB_GET_ERROR(&stream));
        return;
    }
    if (stream.bytes_written > MAX_PLAINTEXT) {
        ESP_LOGE(TAG, "Settings response too long (%u bytes)", (unsigned)stream.bytes_written);
        return;
    }

    uint8_t payload[SecureSession::IV_SIZE + MAX_PLAINTEXT + SecureSession::TAG_SIZE];
    uint8_t* iv = payload;
    uint8_t* ciphertext = payload + SecureSession::IV_SIZE;
    uint8_t* tag = ciphertext + stream.bytes_written;
    if (session->encrypt(plaintext, stream.bytes_written, ciphertext, iv, tag, clientPubKey) != 0) {
        ESP_LOGE(TAG, "Encrypting settings response failed");
        return;
    }

    notifyEncryptedResponse(toothpaste_ResponsePacket_ResponseType_SETTINGS, payload, SecureSession::IV_SIZE + stream.bytes_written + SecureSession::TAG_SIZE);
}

void handleSettingsRequest(const toothpaste_SettingsRequest& request, SecureSession* session)
{
    toothpaste_SettingsResponse response = toothpaste_SettingsResponse_init_default;
    response.total = settingsCount();

    switch (request.which_request) {
        case toothpaste_SettingsRequest_getIndex_tag:
        {
            const SettingDef* def = settingsAt(request.request.getIndex);
            if (def == nullptr) {
                response.status = toothpaste_SettingsResponse_Status_UNKNOWN_SETTING;
                break;
            }
            response.has_descriptor = true;
            describe(def, &response.descriptor);
            response.has_current = true;
            response.current.id = def->id;
            response.current.value = settingsGet(def->id);
            break;
        }

        case toothpaste_SettingsRequest_set_tag:
        {
            const toothpaste_SettingValue& set = request.request.set;
            switch (settingsSet(set.id, set.value)) {
                case SettingsStatus::OK:              response.status = toothpaste_SettingsResponse_Status_OK; break;
                case SettingsStatus::UNKNOWN_SETTING: response.status = toothpaste_SettingsResponse_Status_UNKNOWN_SETTING; break;
                case SettingsStatus::INVALID_VALUE:   response.status = toothpaste_SettingsResponse_Status_INVALID_VALUE; break;
                case SettingsStatus::STORAGE_ERROR:   response.status = toothpaste_SettingsResponse_Status_STORAGE_ERROR; break;
            }
            // Echo the value now in effect (the old one if the change was refused)
            if (settingsFind(set.id) != nullptr) {
                response.has_current = true;
                response.current.id = set.id;
                response.current.value = settingsGet(set.id);
            }
            break;
        }

        default:
            response.status = toothpaste_SettingsResponse_Status_BAD_REQUEST;
            break;
    }

    sendSettingsResponse(response, session);
}
