# Automatically register all .c and .cpp files in this component
file(GLOB_RECURSE component_sources 
     "${CMAKE_CURRENT_LIST_DIR}/*.c"
     "${CMAKE_CURRENT_LIST_DIR}/*.cpp"
)

# Register the component with ESP-IDF
idf_component_register(
    SRCS ${component_sources}           # All source files found
    INCLUDE_DIRS "${CMAKE_CURRENT_LIST_DIR}"  # Header search path
    REQUIRES espHID SecureSession rgbRMT stateManager bt toothPacket cpace settings esp_timer # Optional: list dependencies
)