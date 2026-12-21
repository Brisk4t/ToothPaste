cmake_minimum_required(VERSION 3.16.0)

# Windows has a ~32767-char command-line limit. Move all -I flags into a
# response file so the compiler is invoked as: gcc @includes.rsp ... src.c
set(CMAKE_C_USE_RESPONSE_FILE_FOR_INCLUDES ON)
set(CMAKE_CXX_USE_RESPONSE_FILE_FOR_INCLUDES ON)

# ESP-Mosaico app build (ESP32-S31): installs next to the board's retained Vibe Mode
# launcher. ToothPaste owns the High-Speed USB port for HID, so ESP-Iris runs over UART
# (Mosaico's documented exception for apps whose function needs that port).
# Needs the ESP-IDF commit Mosaico pins (7b9cc1ac79f, see esp-mosaico-vibe's README): v6.2-beta1's
# esp_lcd no longer splits large SPI transfers, so the screen's first frame fails there.
#   idf.py -DTOOTHPASTE_MOSAICO=ON -DMOSAICO_UTILS_ROOT=/path/to/esp-mosaico-utils build
option(TOOTHPASTE_MOSAICO "Build as an ESP-Mosaico app" OFF)

if(TOOTHPASTE_MOSAICO)
    if(NOT MOSAICO_UTILS_ROOT AND DEFINED ENV{MOSAICO_UTILS_ROOT})
        set(MOSAICO_UTILS_ROOT "$ENV{MOSAICO_UTILS_ROOT}")
    endif()
    if(NOT EXISTS "${MOSAICO_UTILS_ROOT}/mosaico-tools/cmake/mosaico_idf_project.cmake")
        message(FATAL_ERROR "TOOTHPASTE_MOSAICO needs MOSAICO_UTILS_ROOT set to an esp-mosaico-utils checkout")
    endif()

    # Standalone defaults: the shared sdkconfig.defaults is tuned for the S3 boards, so
    # the Mosaico build takes Mosaico's app template settings instead
    if(NOT SDKCONFIG_DEFAULTS)
        set(SDKCONFIG_DEFAULTS "sdkconfig.defaults.mosaico")
    endif()

    # The screen's GSP compiler, then Iris, recovery support, the board BSP and the
    # GSP helpers used by components/mosaicoUI
    include("${MOSAICO_UTILS_ROOT}/mosaico-tools/cmake/gsp_compiler.cmake")
    set(iris_src "${MOSAICO_UTILS_ROOT}/ESP-Iris/components/esp_iris")
    list(APPEND EXTRA_COMPONENT_DIRS
        "${iris_src}"
        "${MOSAICO_UTILS_ROOT}/mosaico-tools/components/esp_mosaico_app_recovery"
        "${MOSAICO_UTILS_ROOT}/mosaico-tools/components/esp_mosaico_gsp_bundle"
        "${MOSAICO_UTILS_ROOT}/mosaico-tools/components/esp_mosaico_gsp_iris"
        "${MOSAICO_UTILS_ROOT}/../esp-mosaico-bsp/components/esp-mosaico-bsp")
    include("${MOSAICO_UTILS_ROOT}/mosaico-tools/cmake/mosaico_idf_project.cmake")
    # Separate lockfile: the Mosaico build resolves different components than the S3 builds
    idf_build_set_property(DEPENDENCIES_LOCK "${CMAKE_CURRENT_LIST_DIR}/dependencies.mosaico.lock")
    # The ESP32-S31 BLE controller headers in Mosaico's pinned ESP-IDF (porting_btdm
    # os_mempool.h) convert int to an enum implicitly, which C++ rejects; ToothPaste's
    # C++ files include them through NimBLE
    idf_build_set_property(CXX_COMPILE_OPTIONS "-fpermissive" APPEND)
else()
    include($ENV{IDF_PATH}/tools/cmake/project.cmake)
endif()

project(ToothPaste)

if(TOOTHPASTE_MOSAICO)
    # System Update bundle (.irisfw) for `mosaico.py iris system-update --bundle ...`. Mosaico's
    # system_update.cmake does the same but expects partitions.csv at the project root.
    # Needs a Python with ESP-Iris's host dependencies: -DESP_IRIS_PYTHON=... or $ESP_IRIS_PYTHON
    if(NOT ESP_IRIS_PYTHON AND DEFINED ENV{ESP_IRIS_PYTHON})
        set(ESP_IRIS_PYTHON "$ENV{ESP_IRIS_PYTHON}")
    endif()
    file(STRINGS "${CMAKE_CURRENT_LIST_DIR}/components/ble/ble.h" fw_version_line
         REGEX "#define FIRMWARE_VERSION")
    string(REGEX MATCH "\"([^\"]+)\"" _ "${fw_version_line}")
    set(update_stage_dir "${CMAKE_BINARY_DIR}/system-update")
    set(update_bundle "${CMAKE_BINARY_DIR}/${PROJECT_NAME}-system-update.irisfw")
    # The screen's compiled scene goes into the ui_apps partition in the same bundle
    get_property(ui_apps_image GLOBAL PROPERTY MOSAICO_SYSTEM_UPDATE_UI_APPS_IMAGE)
    get_property(ui_apps_target GLOBAL PROPERTY MOSAICO_SYSTEM_UPDATE_UI_APPS_TARGET)
    if(NOT ui_apps_image)
        message(FATAL_ERROR "components/mosaicoUI did not produce a ui_apps image")
    endif()
    add_custom_target(system-update-bundle
        COMMAND "${CMAKE_COMMAND}" -E rm -rf "${update_stage_dir}"
        COMMAND "${ESP_IRIS_PYTHON}" "${MOSAICO_UTILS_ROOT}/mosaico-tools/tools/prepare_system_update.py"
            --partition-csv "${CMAKE_CURRENT_LIST_DIR}/mosaico/partitions.csv"
            --partition-table "${CMAKE_BINARY_DIR}/partition_table/partition-table.bin"
            --application "${CMAKE_BINARY_DIR}/${PROJECT_NAME}.bin"
            --ui-apps "${ui_apps_image}"
            --stage-dir "${update_stage_dir}"
            --release "${CMAKE_MATCH_1}"
        COMMAND "${ESP_IRIS_PYTHON}" "${iris_src}/tools/esp_iris.py"
            bundle build "${update_stage_dir}/manifest.json"
            --component-root "${update_stage_dir}"
            --output "${update_bundle}"
        DEPENDS app partition_table_bin "${ui_apps_image}" ${ui_apps_target}
        BYPRODUCTS "${update_bundle}"
        COMMENT "Building the ToothPaste System Update bundle"
        VERBATIM)
endif()
