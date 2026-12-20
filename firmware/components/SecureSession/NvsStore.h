#pragma once

// Minimal NVS wrapper with the same storage layout as Arduino's Preferences
// (blobs, u32 and strings in a namespace), so data written by older firmware
// is read back unchanged.

#include <string>
#include <stdint.h>
#include <stddef.h>
#include <nvs.h>

class NvsStore {
public:
    ~NvsStore() { end(); }

    // Open a namespace; readOnly opens fail if the namespace doesn't exist yet
    bool begin(const char* ns, bool readOnly)
    {
        end();
        return nvs_open(ns, readOnly ? NVS_READONLY : NVS_READWRITE, &handle_) == ESP_OK;
    }

    // Commit pending writes and close
    void end()
    {
        if (handle_ != 0) {
            nvs_commit(handle_);
            nvs_close(handle_);
            handle_ = 0;
        }
    }

    // True if the key exists with any type
    bool isKey(const char* key)
    {
        return handle_ != 0 && nvs_find_key(handle_, key, nullptr) == ESP_OK;
    }

    // Erase one key, or the whole namespace
    bool remove(const char* key) { return handle_ != 0 && nvs_erase_key(handle_, key) == ESP_OK; }
    bool clear() { return handle_ != 0 && nvs_erase_all(handle_) == ESP_OK; }

    // Blobs
    size_t getBytesLength(const char* key)
    {
        size_t len = 0;
        if (handle_ == 0 || nvs_get_blob(handle_, key, nullptr, &len) != ESP_OK) {
            return 0;
        }
        return len;
    }
    size_t getBytes(const char* key, void* buf, size_t maxLen)
    {
        size_t len = getBytesLength(key);
        if (len == 0 || len > maxLen || nvs_get_blob(handle_, key, buf, &len) != ESP_OK) {
            return 0;
        }
        return len;
    }
    bool putBytes(const char* key, const void* buf, size_t len)
    {
        return handle_ != 0 && nvs_set_blob(handle_, key, buf, len) == ESP_OK;
    }

    // Unsigned 32-bit integers
    uint32_t getUInt(const char* key, uint32_t defaultValue = 0)
    {
        uint32_t value = defaultValue;
        if (handle_ == 0 || nvs_get_u32(handle_, key, &value) != ESP_OK) {
            return defaultValue;
        }
        return value;
    }
    bool putUInt(const char* key, uint32_t value)
    {
        return handle_ != 0 && nvs_set_u32(handle_, key, value) == ESP_OK;
    }

    // Strings; returns false if the key is missing
    bool getString(const char* key, std::string& out)
    {
        size_t len = 0;
        if (handle_ == 0 || nvs_get_str(handle_, key, nullptr, &len) != ESP_OK || len == 0) {
            return false;
        }
        out.resize(len);
        if (nvs_get_str(handle_, key, &out[0], &len) != ESP_OK) {
            return false;
        }
        out.resize(len - 1); // drop the stored terminator
        return true;
    }
    bool putString(const char* key, const char* value)
    {
        return handle_ != 0 && nvs_set_str(handle_, key, value) == ESP_OK;
    }

private:
    nvs_handle_t handle_ = 0;
};
