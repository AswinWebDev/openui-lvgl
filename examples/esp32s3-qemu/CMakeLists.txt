# OpenUI for LVGL on an ESP32-S3: the renderer as firmware, for Espressif's QEMU (virtual
# RGB display, gateway on the serial port) or, with a display driver swapped in, a board.
#   . $IDF_PATH/export.sh && idf.py build          (see README.md here)
cmake_minimum_required(VERSION 3.16)
include($ENV{IDF_PATH}/tools/cmake/project.cmake)
project(openui_lvgl_esp32s3)
