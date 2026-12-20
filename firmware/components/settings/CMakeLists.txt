# Persistent, self-describing device settings (see settings.h)
idf_component_register(
    SRCS "settings.cpp"
    INCLUDE_DIRS "."
    REQUIRES nvs_flash
)
