# A firmware-shaped consumer of the renderer library, built with plain CMake: LVGL from
# the pinned sources (make deps) with config/lv_conf.h, then add_subdirectory() of this
# repository. `make cmake-check` builds it and runs the handshake in main.c.
cmake_minimum_required(VERSION 3.16)
project(oui_cmake_consumer C)
get_filename_component(REPO "${CMAKE_CURRENT_SOURCE_DIR}/../.." ABSOLUTE)
file(GLOB_RECURSE LVGL_SRC "${REPO}/vendor/lvgl-9.2.2/src/*.c")
add_library(lvgl STATIC ${LVGL_SRC})
target_include_directories(lvgl PUBLIC "${REPO}/vendor/lvgl-9.2.2" "${REPO}/config")
target_compile_definitions(lvgl PUBLIC LV_CONF_INCLUDE_SIMPLE)
target_compile_options(lvgl PRIVATE -w)
add_subdirectory("${REPO}" openui-lvgl)
add_executable(firmware main.c)
target_link_libraries(firmware PRIVATE openui_lvgl)
