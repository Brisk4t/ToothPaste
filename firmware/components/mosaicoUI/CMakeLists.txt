# ToothPaste's screen on the ESP-Mosaico (ESP32-S31). Other targets have no screen,
# so the component is empty there and pulls in none of the Mosaico dependencies.
idf_build_get_property(target IDF_TARGET)
if(NOT target STREQUAL "esp32s31")
    idf_component_register()
    return()
endif()

idf_component_register(
    SRCS "tp_ui.c" "tp_display.c" "tp_screen.c" "tp_power.c" "tp_vibe_prefs.c"
    INCLUDE_DIRS "include"
    # mosaico_recovery_contract.h names the sysmeta partition holding Vibe Mode's settings
    PRIV_INCLUDE_DIRS "${MOSAICO_UTILS_ROOT}/mosaico-tools/include"
    REQUIRES esp-gsp
    PRIV_REQUIRES esp_mosaico_gsp_bundle esp_mosaico_gsp_iris esp-mosaico-bsp
        esp_lcd esp_display_present esp_timer log nvs_flash)

# Compile ui/main.json into the deployable bundle that is installed into ui_apps
include("${MOSAICO_UTILS_ROOT}/mosaico-tools/cmake/gsp_bundle.cmake")
mosaico_gsp_add_ui_bundle(${COMPONENT_LIB} "ui/main.json")
