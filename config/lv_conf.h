/**
 * LVGL configuration for OpenUI for LVGL.
 *
 * Only the options this project depends on are set here; every other option
 * keeps the LVGL 9.2 default from lv_conf_internal.h. Each value can be
 * overridden on the compiler command line (-DLV_MEM_SIZE=...), which is how
 * the simulator, the test build and a firmware build pick their own limits.
 */
#ifndef LV_CONF_H
#define LV_CONF_H

/* 16-bit RGB565: the common format of SPI/RGB TFT panels on microcontrollers. */
#ifndef LV_COLOR_DEPTH
#define LV_COLOR_DEPTH 16
#endif

/* LVGL's own bounded heap. Every widget, style and string the renderer creates
 * lives here, so peak use of this heap is the renderer's dynamic RAM. */
#ifndef LV_USE_STDLIB_MALLOC
#define LV_USE_STDLIB_MALLOC LV_STDLIB_BUILTIN
#endif
#ifndef LV_MEM_SIZE
#define LV_MEM_SIZE (128 * 1024U)
#endif

#define LV_USE_OS LV_OS_NONE
#ifndef LV_DEF_REFR_PERIOD
#define LV_DEF_REFR_PERIOD 16
#endif
#define LV_DPI_DEF 130
#define LV_USE_FLOAT 0

/* Diagnostics: warnings and errors only. The host registers a print callback. */
#ifndef LV_USE_LOG
#define LV_USE_LOG 1
#endif
#define LV_LOG_LEVEL LV_LOG_LEVEL_WARN
#define LV_LOG_PRINTF 0

#ifndef LV_USE_ASSERT_OBJ
#define LV_USE_ASSERT_OBJ 0
#endif

/* Fonts used by the OpenUI text variants (caption, body, heading, title, metric). */
#define LV_FONT_MONTSERRAT_12 1
#define LV_FONT_MONTSERRAT_14 1
#define LV_FONT_MONTSERRAT_16 1
#define LV_FONT_MONTSERRAT_20 1
#define LV_FONT_MONTSERRAT_28 1
#define LV_FONT_DEFAULT &lv_font_montserrat_14

/* A dark theme suits a studio desk; hosts can call lv_theme_default_init(). */
#define LV_USE_THEME_DEFAULT 1
#ifndef LV_THEME_DEFAULT_DARK
#define LV_THEME_DEFAULT_DARK 1
#endif

/* Native widgets the renderer maps OpenUI components onto. */
#define LV_USE_LABEL 1
#define LV_USE_BUTTON 1
#define LV_USE_SLIDER 1
#define LV_USE_BAR 1
#define LV_USE_ARC 1
#define LV_USE_SWITCH 1
#define LV_USE_CHECKBOX 1
#define LV_USE_TEXTAREA 1
#define LV_USE_DROPDOWN 1
#define LV_USE_LIST 1
#define LV_USE_LED 1
#define LV_USE_SPINNER 1
#define LV_USE_KEYBOARD 1
#define LV_USE_BUTTONMATRIX 1
#define LV_USE_FLEX 1

/* Widgets the renderer does not use. */
#define LV_USE_ANIMIMG 0
#define LV_USE_CALENDAR 0
#define LV_USE_CANVAS 0
#define LV_USE_CHART 0
#define LV_USE_IMAGEBUTTON 0
#define LV_USE_MENU 0
#define LV_USE_MSGBOX 0
#define LV_USE_ROLLER 0
#define LV_USE_SCALE 0
#define LV_USE_SPAN 0
#define LV_USE_SPINBOX 0
#define LV_USE_TABLE 0
#define LV_USE_TABVIEW 0
#define LV_USE_TILEVIEW 0
#define LV_USE_WIN 0
#define LV_USE_GRID 0
#define LV_USE_SYSMON 0

#endif /*LV_CONF_H*/
