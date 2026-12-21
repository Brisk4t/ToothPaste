idf_component_register(
    SRCS
        "main.cpp"
        "log_config.cpp"
        "settings_registry.cpp"
        "mosaico_screen.cpp"
    INCLUDE_DIRS "${CMAKE_CURRENT_LIST_DIR}"
    REQUIRES espHID ble hwUI rgbRMT SecureSession stateManager settings tinyusb
)

# Mosaico app builds also start ESP-Iris and the launcher's recovery support. Linked after
# registration: REQUIRES is read before sdkconfig, so it can't depend on a CONFIG_ value.
if(CONFIG_TOOTHPASTE_MOSAICO)
    target_link_libraries(${COMPONENT_LIB} PRIVATE idf::esp_iris idf::esp_mosaico_app_recovery idf::mosaicoUI)
endif()
