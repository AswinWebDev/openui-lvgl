/**
 * OpenUI for LVGL on an ESP32-S3.
 *
 * The same device code as the desktop simulator (the renderer, LVGL 9.2, the example
 * firmware strip in examples/device_host.c), built as ESP32-S3 firmware with ESP-IDF:
 *
 *   display   Espressif's QEMU virtual RGB panel (esp_lcd_qemu_rgb), 480x320 RGB565,
 *             drawn through a 40-line partial buffer as on a board with an SPI panel
 *   gateway   UART0: protocol lines in and out, fed to oui_feed() as they arrive
 *   input     QEMU has no touchscreen, so a keypad reads keys injected on the same
 *             serial line as "!key right 3" (a board would read its touch controller
 *             or encoder instead); "!profile name" and "!stats" mirror the simulator
 *
 * On a board, replace panel_init() and flush_cb() with the board's LCD driver; nothing
 * else changes.
 */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "driver/uart.h"
#include "esp_heap_caps.h"
#include "esp_lcd_panel_ops.h"
#include "esp_lcd_qemu_rgb.h"
#include "esp_system.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"

#include "device_host.h"
#include "lvgl.h"
#include "openui_lvgl.h"

#define W 480
#define H 320
#define DRAW_LINES 40
#define STRIP_W 112
#define LINK UART_NUM_0

static esp_lcd_panel_handle_t panel;
static oui_ui_t *ui;
static lv_group_t *group;
static uint8_t *draw_buf;

/* ─── Display ─── */

static void panel_init(void)
{
    const esp_lcd_rgb_qemu_config_t cfg = {.width = W, .height = H, .bpp = RGB_QEMU_BPP_16};
    ESP_ERROR_CHECK(esp_lcd_new_rgb_qemu(&cfg, &panel));
    ESP_ERROR_CHECK(esp_lcd_panel_reset(panel));
    ESP_ERROR_CHECK(esp_lcd_panel_init(panel));
}

static void flush_cb(lv_display_t *disp, const lv_area_t *a, uint8_t *px)
{
    esp_lcd_panel_draw_bitmap(panel, a->x1, a->y1, a->x2 + 1, a->y2 + 1, px);
    lv_display_flush_ready(disp);
}

static uint32_t tick_ms(void) { return (uint32_t)(esp_timer_get_time() / 1000); }

/* ─── Keypad (keys injected over the serial line) ─── */

#define KEYQ 64
typedef struct {
    uint32_t key;
    bool pressed;
} key_event_t;
static key_event_t keyq[KEYQ];
static int keyq_head, keyq_len;

static void push_key(uint32_t key)
{
    if(keyq_len + 2 > KEYQ) return;
    keyq[(keyq_head + keyq_len++) % KEYQ] = (key_event_t){key, true};
    keyq[(keyq_head + keyq_len++) % KEYQ] = (key_event_t){key, false};
}

static void keypad_read(lv_indev_t *indev, lv_indev_data_t *data)
{
    (void)indev;
    static uint32_t last;
    if(keyq_len) {
        data->key = last = keyq[keyq_head].key;
        data->state = keyq[keyq_head].pressed ? LV_INDEV_STATE_PRESSED : LV_INDEV_STATE_RELEASED;
        keyq_head = (keyq_head + 1) % KEYQ;
        keyq_len--;
        data->continue_reading = keyq_len > 0;
    }
    else {
        data->key = last;
        data->state = LV_INDEV_STATE_RELEASED;
    }
}

static uint32_t key_code(const char *name)
{
    static const struct {
        const char *name;
        uint32_t code;
    } keys[] = {{"up", LV_KEY_UP},     {"down", LV_KEY_DOWN}, {"right", LV_KEY_RIGHT}, {"left", LV_KEY_LEFT},
                {"enter", LV_KEY_ENTER}, {"esc", LV_KEY_ESC},  {"next", LV_KEY_NEXT},   {"prev", LV_KEY_PREV}};
    for(size_t i = 0; i < sizeof(keys) / sizeof(keys[0]); i++)
        if(strcmp(name, keys[i].name) == 0) return keys[i].code;
    return 0;
}

/* ─── Serial link ─── */

static void send_cb(const char *line, size_t len, void *user)
{
    (void)user;
    uart_write_bytes(LINK, line, len);
    uart_write_bytes(LINK, "\n", 1);
}

static void cmd_stats(void)
{
    lv_mem_monitor_t mon;
    lv_mem_monitor(&mon);
    const oui_stats_t *s = oui_get_stats(ui);
    char buf[320];
    int n = snprintf(buf, sizeof(buf),
                     "!stats {\"chip\":\"esp32s3\",\"heap_free\":%u,\"heap_min_free\":%u,\"lvgl_pool\":%u,"
                     "\"lvgl_used\":%u,\"lvgl_max\":%u,\"nodes\":%u,\"peak_nodes\":%u,\"ops\":%u,\"rejected\":%u,"
                     "\"events\":%u,\"draw_buf_bytes\":%d}\n",
                     (unsigned)esp_get_free_heap_size(), (unsigned)esp_get_minimum_free_heap_size(),
                     (unsigned)mon.total_size, (unsigned)(mon.total_size - mon.free_size), (unsigned)mon.max_used,
                     (unsigned)s->nodes, (unsigned)s->peak_nodes, (unsigned)s->ops, (unsigned)s->rejected, (unsigned)s->events,
                     W * DRAW_LINES * 2);
    uart_write_bytes(LINK, buf, (size_t)n);
}

static void command(char *line)
{
    char cmd[16] = "", arg[24] = "";
    int count = 1;
    sscanf(line, "!%15s %23s %d", cmd, arg, &count);
    if(strcmp(cmd, "key") == 0) {
        uint32_t code = key_code(arg);
        for(int i = 0; code && i < count && i < 20; i++) push_key(code);
    }
    else if(strcmp(cmd, "profile") == 0) device_host_set_profile(arg);
    else if(strcmp(cmd, "stats") == 0) cmd_stats();
}

/* Protocol bytes go to oui_feed() exactly as received (the renderer frames lines and
 * enforces its own limits); lines starting with '!' are commands for this firmware. */
static void handle_input(const char *buf, size_t n)
{
    static enum { AT_START, IN_CMD, IN_PROTO } state = AT_START;
    static char cmd[64];
    static size_t cmd_len;
    size_t run = 0;
    for(size_t i = 0; i < n; i++) {
        char c = buf[i];
        if(state == AT_START) {
            if(c == '!') {
                state = IN_CMD;
                cmd_len = 0;
            }
            else {
                state = IN_PROTO;
                run = i;
            }
        }
        if(state == IN_CMD) {
            if(c == '\n') {
                cmd[cmd_len] = '\0';
                command(cmd);
                state = AT_START;
            }
            else if(cmd_len < sizeof(cmd) - 1) cmd[cmd_len++] = c;
        }
        else if(state == IN_PROTO && c == '\n') {
            oui_feed(ui, buf + run, i - run + 1);
            state = AT_START;
        }
    }
    if(state == IN_PROTO) oui_feed(ui, buf + run, n - run);
}

/* ─── Screen: the firmware strip on the left, the OpenUI panel on the right ─── */

static lv_obj_t *setup_screen(void)
{
    lv_obj_t *scr = lv_screen_active();
    lv_obj_set_flex_flow(scr, LV_FLEX_FLOW_ROW);
    lv_obj_set_style_pad_all(scr, 0, 0);
    lv_obj_set_style_pad_column(scr, 0, 0);
    lv_obj_remove_flag(scr, LV_OBJ_FLAG_SCROLLABLE);

    lv_obj_t *strip = lv_obj_create(scr);
    lv_obj_set_size(strip, STRIP_W, LV_PCT(100));
    lv_obj_set_style_radius(strip, 0, 0);
    lv_obj_set_style_border_width(strip, 0, 0);
    lv_obj_set_style_pad_all(strip, 8, 0);
    lv_obj_set_style_bg_color(strip, lv_color_hex(0x0d0f13), 0);
    lv_obj_remove_flag(strip, LV_OBJ_FLAG_SCROLLABLE);
    device_host_init(strip);

    lv_obj_t *mount = lv_obj_create(scr);
    lv_obj_set_height(mount, LV_PCT(100));
    lv_obj_set_flex_grow(mount, 1);
    lv_obj_set_style_radius(mount, 0, 0);
    lv_obj_set_style_border_width(mount, 0, 0);
    lv_obj_set_style_pad_all(mount, 10, 0);
    lv_obj_set_style_pad_row(mount, 10, 0);
    lv_obj_set_layout(mount, LV_LAYOUT_FLEX);
    lv_obj_set_flex_flow(mount, LV_FLEX_FLOW_COLUMN);
    lv_obj_set_scroll_dir(mount, LV_DIR_VER);
    return mount;
}

void app_main(void)
{
    const uart_config_t uc = {.baud_rate = 921600, .data_bits = UART_DATA_8_BITS, .parity = UART_PARITY_DISABLE,
                              .stop_bits = UART_STOP_BITS_1, .flow_ctrl = UART_HW_FLOWCTRL_DISABLE,
                              .source_clk = UART_SCLK_DEFAULT};
    ESP_ERROR_CHECK(uart_driver_install(LINK, 4096, 4096, 0, NULL, 0));
    ESP_ERROR_CHECK(uart_param_config(LINK, &uc));
    size_t heap_at_boot = esp_get_free_heap_size();
    panel_init();
    lv_init();
    lv_tick_set_cb(tick_ms);
    lv_display_t *disp = lv_display_create(W, H);
    lv_display_set_color_format(disp, LV_COLOR_FORMAT_RGB565);
    lv_display_set_flush_cb(disp, flush_cb);
    draw_buf = heap_caps_malloc(W * DRAW_LINES * 2, MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT);
    lv_display_set_buffers(disp, draw_buf, NULL, W * DRAW_LINES * 2, LV_DISPLAY_RENDER_MODE_PARTIAL);

    group = lv_group_create();
    lv_group_set_default(group);
    lv_indev_t *kp = lv_indev_create();
    lv_indev_set_type(kp, LV_INDEV_TYPE_KEYPAD);
    lv_indev_set_read_cb(kp, keypad_read);
    lv_indev_set_group(kp, group);

    oui_config_t cfg;
    oui_config_init(&cfg);
    cfg.parent = setup_screen();
    cfg.group = group;
    cfg.send = send_cb;
    cfg.on_event = device_host_on_event;
    ui = oui_create(&cfg);
    if(!ui) abort();

    char hello[128];
    int n = snprintf(hello, sizeof(hello), "!boot esp32s3 openui_lvgl %s heap_free=%u heap_at_boot=%u\n", OUI_VERSION,
                     (unsigned)esp_get_free_heap_size(), (unsigned)heap_at_boot);
    uart_write_bytes(LINK, hello, (size_t)n);

    static char buf[1024];
    for(;;) {
        int got = uart_read_bytes(LINK, buf, sizeof(buf), pdMS_TO_TICKS(2));
        if(got > 0) handle_input(buf, (size_t)got);
        lv_timer_handler();
        oui_poll(ui);
        vTaskDelay(pdMS_TO_TICKS(3));
    }
}
