# OpenUI for LVGL: the device renderer as a library, for CMake and ESP-IDF projects.
#
# ESP-IDF: put this repository in your project's components/ folder (or add it with the
# component manager, idf_component.yml); it requires the lvgl component (LVGL 9.2).
#
# Plain CMake: your project provides an `lvgl` target (LVGL's own CMakeLists does), then
#   add_subdirectory(openui-lvgl)
#   target_link_libraries(firmware PRIVATE openui_lvgl)
#
# The renderer is two C11 files with no libc dependencies beyond string.h; the gateway
# (host/) and the simulator are not part of it.
cmake_minimum_required(VERSION 3.16)

set(OUI_SOURCES src/openui_lvgl.c src/oui_widgets.c)

if(ESP_PLATFORM)
  idf_component_register(SRCS ${OUI_SOURCES} INCLUDE_DIRS include PRIV_INCLUDE_DIRS src REQUIRES lvgl)
  return()
endif()

project(openui_lvgl VERSION 0.3.0 LANGUAGES C)

add_library(openui_lvgl STATIC ${OUI_SOURCES})
target_include_directories(openui_lvgl PUBLIC include PRIVATE src)
target_compile_features(openui_lvgl PRIVATE c_std_11)
if(TARGET lvgl)
  target_link_libraries(openui_lvgl PUBLIC lvgl)
elseif(TARGET lvgl::lvgl)
  target_link_libraries(openui_lvgl PUBLIC lvgl::lvgl)
else()
  message(FATAL_ERROR "openui_lvgl needs an `lvgl` target (LVGL 9.2): add LVGL to your project first")
endif()
