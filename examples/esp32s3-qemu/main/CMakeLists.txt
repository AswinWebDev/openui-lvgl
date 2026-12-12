# The firmware: main.c plus the simulator's example firmware glue (the studio-light strip),
# so the emulated board runs the same device code as the desktop simulator.
idf_component_register(
  SRCS main.c ../../device_host.c
  INCLUDE_DIRS . ../..
  REQUIRES esp_driver_uart esp_lcd esp_timer)
