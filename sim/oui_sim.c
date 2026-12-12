/**
 * OpenUI for LVGL desktop simulator.
 *
 * Runs the device side exactly as firmware would: LVGL 9.2 draws into an RGB565
 * framebuffer through a partial render buffer, the renderer (openui_lvgl.c)
 * consumes protocol lines, and native pointer, keypad and encoder input
 * devices drive the widgets.
 *
 * stdin carries two kinds of lines: protocol lines from the gateway, fed to
 * oui_feed() unchanged, and simulator commands starting with '!'. stdout
 * carries the renderer's lines (READY, ACK, EV, ERR) and '!' replies.
 *
 *   --width N --height N   screen size (default 480x320)
 *   --realtime             LVGL time follows the wall clock (interactive use);
 *                          otherwise time advances only with "!tick ms"
 *   --keyboard             show an on-screen keyboard for text inputs
 *   --nodes N              renderer node pool size (default 128)
 *
 * Commands: !tick ms | !ptr x y 0|1 | !key name|code [count] | !text "utf8" |
 *   !enc diff | !encbtn 0|1 | !find key | !focus | !dump | !stats | !host |
 *   !snap file.ppm | !frames 0|1 | !link 0|1 | !profile studio|greenhouse|recorder|none |
 *   !sync n | !quit
 */
#include "../examples/device_host.h"
#include "openui_lvgl.h"

#include <errno.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#ifdef __EMSCRIPTEN__
#include <emscripten.h>
#else
#include <poll.h>
#include <unistd.h>
#endif

#define DRAW_LINES 40
#define STRIP_W 112

static int W = 480, H = 320;
static uint16_t *fb;          /* full RGB565 frame, for snapshots and the web view */
static uint8_t *draw_buf;     /* partial render buffer, as on a microcontroller */
static bool frames_on, realtime, keyboard_on;
static int dirty_x1 = 1 << 30, dirty_y1 = 1 << 30, dirty_x2 = -1, dirty_y2 = -1;
static uint32_t frame_count, flush_count;
static uint64_t render_ns;
static oui_ui_t *ui;
static lv_group_t *group;
static lv_obj_t *mount;
static bool linked = true;

/* Pointer samples wait in a queue so that LVGL reads every press and release,
 * even when a quick tap delivers both between two input polls (a touch
 * controller latches a tap the same way). Moves while the state is unchanged
 * replace the queued sample, so dragging never fills the queue. */
typedef struct {
    int32_t x, y;
    bool pressed;
} pointer_sample_t;
#define PTRQ 64
static pointer_sample_t pointer, ptrq[PTRQ];
static int ptrq_head, ptrq_len;

#define KEYQ 512
typedef struct {
    uint32_t key;
    bool pressed;
} key_event_t;
static key_event_t keyq[KEYQ];
static int keyq_head, keyq_len;
static int32_t enc_diff;
static bool enc_pressed;

/* ------------------------------------------------------------------ */

static uint64_t now_ns(void)
{
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return (uint64_t)ts.tv_sec * 1000000000ull + (uint64_t)ts.tv_nsec;
}

static void out_line(const char *s, size_t len)
{
    fwrite(s, 1, len, stdout);
    fputc('\n', stdout);
    fflush(stdout);
}

static void send_cb(const char *line, size_t len, void *user)
{
    (void)user;
    if(linked) out_line(line, len);
}

static void on_event(oui_ui_t *u, const oui_event_t *ev, void *user)
{
    device_host_on_event(u, ev, user);
}

static void log_cb(lv_log_level_t level, const char *buf)
{
    (void)level;
    fprintf(stderr, "lvgl: %s", buf);
}

static const char b64[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

static void emit_frame(int x1, int y1, int x2, int y2)
{
    int w = x2 - x1 + 1, h = y2 - y1 + 1;
    size_t raw = (size_t)w * h * 2;
    uint8_t *bytes = malloc(raw);
    char *txt = malloc(raw / 3 * 4 + 8);
    if(!bytes || !txt) {
        free(bytes);
        free(txt);
        return;
    }
    size_t k = 0;
    for(int y = y1; y <= y2; y++) {
        for(int x = x1; x <= x2; x++) {
            uint16_t p = fb[y * W + x];
            bytes[k++] = (uint8_t)(p & 0xff);
            bytes[k++] = (uint8_t)(p >> 8);
        }
    }
    size_t o = 0;
    for(size_t i = 0; i < raw; i += 3) {
        uint32_t v = (uint32_t)bytes[i] << 16;
        if(i + 1 < raw) v |= (uint32_t)bytes[i + 1] << 8;
        if(i + 2 < raw) v |= bytes[i + 2];
        txt[o++] = b64[(v >> 18) & 63];
        txt[o++] = b64[(v >> 12) & 63];
        txt[o++] = i + 1 < raw ? b64[(v >> 6) & 63] : '=';
        txt[o++] = i + 2 < raw ? b64[v & 63] : '=';
    }
    txt[o] = '\0';
    printf("!frame %d %d %d %d %s\n", x1, y1, w, h, txt);
    fflush(stdout);
    free(bytes);
    free(txt);
    frame_count++;
}

static void flush_cb(lv_display_t *disp, const lv_area_t *area, uint8_t *px)
{
    int w = area->x2 - area->x1 + 1;
    const uint16_t *src = (const uint16_t *)px;
    for(int y = area->y1; y <= area->y2; y++)
        memcpy(&fb[y * W + area->x1], &src[(y - area->y1) * w], (size_t)w * 2);
    if(area->x1 < dirty_x1) dirty_x1 = area->x1;
    if(area->y1 < dirty_y1) dirty_y1 = area->y1;
    if(area->x2 > dirty_x2) dirty_x2 = area->x2;
    if(area->y2 > dirty_y2) dirty_y2 = area->y2;
    flush_count++;
    if(lv_display_flush_is_last(disp)) {
        if(frames_on && dirty_x2 >= 0) emit_frame(dirty_x1, dirty_y1, dirty_x2, dirty_y2);
        dirty_x1 = dirty_y1 = 1 << 30;
        dirty_x2 = dirty_y2 = -1;
    }
    lv_display_flush_ready(disp);
}

static void pointer_read(lv_indev_t *indev, lv_indev_data_t *data)
{
    (void)indev;
    if(ptrq_len) {
        pointer = ptrq[ptrq_head];
        ptrq_head = (ptrq_head + 1) % PTRQ;
        ptrq_len--;
        data->continue_reading = ptrq_len > 0;
    }
    data->point.x = pointer.x;
    data->point.y = pointer.y;
    data->state = pointer.pressed ? LV_INDEV_STATE_PRESSED : LV_INDEV_STATE_RELEASED;
}

static void push_pointer(int32_t x, int32_t y, bool pressed)
{
    pointer_sample_t *last = ptrq_len ? &ptrq[(ptrq_head + ptrq_len - 1) % PTRQ] : NULL;
    if(last && last->pressed == pressed) {
        last->x = x;
        last->y = y;
        return;
    }
    if(ptrq_len == PTRQ) { /* full: drop the oldest sample, keep the newest */
        ptrq_head = (ptrq_head + 1) % PTRQ;
        ptrq_len--;
    }
    ptrq[(ptrq_head + ptrq_len++) % PTRQ] = (pointer_sample_t){x, y, pressed};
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

/* Encoder button changes wait in a queue for the same reason as pointer samples. */
#define ENCQ 16
static bool encq[ENCQ];
static int encq_head, encq_len;

static void encoder_read(lv_indev_t *indev, lv_indev_data_t *data)
{
    (void)indev;
    data->enc_diff = (int16_t)enc_diff;
    enc_diff = 0;
    if(encq_len) {
        enc_pressed = encq[encq_head];
        encq_head = (encq_head + 1) % ENCQ;
        encq_len--;
        data->continue_reading = encq_len > 0;
    }
    data->state = enc_pressed ? LV_INDEV_STATE_PRESSED : LV_INDEV_STATE_RELEASED;
}

static void push_encoder_button(bool pressed)
{
    bool last = encq_len ? encq[(encq_head + encq_len - 1) % ENCQ] : enc_pressed;
    if(last == pressed) return;
    if(encq_len == ENCQ) {
        encq_head = (encq_head + 1) % ENCQ;
        encq_len--;
    }
    encq[(encq_head + encq_len++) % ENCQ] = pressed;
}

static void push_key(uint32_t key)
{
    if(keyq_len + 2 > KEYQ) return;
    keyq[(keyq_head + keyq_len++) % KEYQ] = (key_event_t){key, true};
    keyq[(keyq_head + keyq_len++) % KEYQ] = (key_event_t){key, false};
}

/* Run LVGL for `ms` milliseconds of simulated time, in small steps. */
static void advance(uint32_t ms)
{
    while(ms) {
        uint32_t step = ms < 5 ? ms : 5;
        lv_tick_inc(step);
        uint64_t t0 = now_ns();
        lv_timer_handler();
        render_ns += now_ns() - t0;
        oui_poll(ui);
        ms -= step;
    }
}

/* ------------------------------------------------------------------ */
/* Commands                                                            */
/* ------------------------------------------------------------------ */

static uint32_t key_code(const char *name)
{
    static const struct {
        const char *name;
        uint32_t code;
    } keys[] = {
        {"up", LV_KEY_UP},       {"down", LV_KEY_DOWN},     {"right", LV_KEY_RIGHT}, {"left", LV_KEY_LEFT},
        {"esc", LV_KEY_ESC},     {"del", LV_KEY_DEL},       {"backspace", LV_KEY_BACKSPACE},
        {"enter", LV_KEY_ENTER}, {"next", LV_KEY_NEXT},     {"tab", LV_KEY_NEXT},    {"prev", LV_KEY_PREV},
        {"home", LV_KEY_HOME},   {"end", LV_KEY_END},
    };
    for(size_t i = 0; i < sizeof(keys) / sizeof(keys[0]); i++)
        if(strcmp(name, keys[i].name) == 0) return keys[i].code;
    char *end;
    unsigned long v = strtoul(name, &end, 10);
    return *end ? 0 : (uint32_t)v;
}

/* Parse a "quoted" UTF-8 argument with \" \\ \n escapes; returns a static buffer. */
static const char *quoted_arg(const char *s)
{
    static char buf[2048];
    size_t n = 0;
    while(*s == ' ') s++;
    if(*s++ != '"') return NULL;
    while(*s && *s != '"' && n < sizeof(buf) - 1) {
        if(*s == '\\' && s[1]) {
            s++;
            buf[n++] = *s == 'n' ? '\n' : *s;
        }
        else buf[n++] = *s;
        s++;
    }
    buf[n] = '\0';
    return buf;
}

/*
 * The next UTF-8 character of s, packed the way lv_textarea_add_char() reads a
 * key: its bytes in memory order (little endian), as LVGL's keypad delivers it.
 */
static uint32_t utf8_next(const char *s, size_t *i)
{
    const unsigned char *p = (const unsigned char *)s + *i;
    int len = p[0] >= 0xf0 ? 4 : p[0] >= 0xe0 ? 3 : p[0] >= 0xc0 ? 2 : 1;
    int k = 1;
    while(k < len && (p[k] & 0xc0) == 0x80) k++;
    if(k < len) k = 1; /* truncated sequence: pass the lead byte alone */
    uint32_t c = 0;
    for(int b = 0; b < k; b++) c |= (uint32_t)p[b] << (8 * b);
    *i += (size_t)k;
    return c;
}

static void write_ppm(const char *path)
{
    lv_obj_invalidate(lv_screen_active());
    lv_refr_now(NULL);
    FILE *f = fopen(path, "wb");
    if(!f) {
        printf("!error snap %s\n", strerror(errno));
        return;
    }
    fprintf(f, "P6\n%d %d\n255\n", W, H);
    for(int i = 0; i < W * H; i++) {
        uint16_t p = fb[i];
        unsigned char rgb[3] = {(unsigned char)(((p >> 11) & 31) * 255 / 31), (unsigned char)(((p >> 5) & 63) * 255 / 63),
                                (unsigned char)((p & 31) * 255 / 31)};
        fwrite(rgb, 1, 3, f);
    }
    fclose(f);
    printf("!snapped %s\n", path);
}

static void cmd_find(const char *key)
{
    lv_obj_t *o = key[0] == '#' ? oui_find_id(ui, (uint16_t)atoi(key + 1)) : oui_find(ui, key);
    if(!o) {
        printf("!found %s -\n", key);
        return;
    }
    lv_obj_update_layout(lv_screen_active());
    lv_obj_scroll_to_view_recursive(o, LV_ANIM_OFF);
    lv_obj_update_layout(lv_screen_active());
    lv_area_t a;
    lv_obj_get_coords(o, &a);
    const char *text = lv_obj_check_type(o, &lv_textarea_class) ? lv_textarea_get_text(o) : "";
    printf("!found %s %d %d %d %d %u\n", key, (int)(a.x1 + a.x2) / 2, (int)(a.y1 + a.y2) / 2, (int)(a.x2 - a.x1 + 1),
           (int)(a.y2 - a.y1 + 1), (unsigned)strlen(text));
}

static void cmd_stats(void)
{
    lv_mem_monitor_t mon;
    lv_mem_monitor(&mon);
    const oui_stats_t *s = oui_get_stats(ui);
    printf("!stats {\"heap_pool\":%u,\"heap_total\":%zu,\"heap_used\":%zu,\"heap_max\":%zu,\"heap_frag\":%u,"
           "\"nodes\":%u,\"peak_nodes\":%u,\"lines\":%u,\"bytes\":%u,\"ops\":%u,\"rejected\":%u,"
           "\"overlong\":%u,\"events\":%u,\"stale_values\":%u,\"batches\":%u,\"reentrant\":%u,"
           "\"flushes\":%u,\"frames\":%u,\"render_ms\":%.3f,\"draw_buf_bytes\":%d,\"width\":%d,\"height\":%d}\n",
           (unsigned)LV_MEM_SIZE, mon.total_size, mon.total_size - mon.free_size, mon.max_used, mon.frag_pct, s->nodes, s->peak_nodes,
           s->lines, s->bytes, s->ops, s->rejected, s->overlong, s->events, s->stale_values, s->batches,
           s->reentrant, flush_count, frame_count, (double)render_ns / 1e6, W * DRAW_LINES * 2, W, H);
}

static void cmd_host(void)
{
    const device_state_t *d = device_host_state();
#define B(v) ((v) ? "true" : "false")
    printf("!host {\"profile\":\"%s\",\"brightness\":%d,\"kelvin\":%d,\"power\":%s,\"tally\":%s,\"stream\":\"%s\","
           "\"linked\":%s,\"events\":%u,\"fan\":%d,\"vent_north\":%s,\"vent_roof\":%s,\"pump\":%s,\"waterings\":%u,"
           "\"recording\":%s,\"rec_ms\":%u}\n",
           d->profile, d->brightness, d->kelvin, B(d->power), B(d->tally), d->stream, B(d->linked), d->events, d->fan,
           B(d->vent_north), B(d->vent_roof), B(d->pump), d->waterings, B(d->recording), d->rec_ms);
#undef B
}

static void command(char *line)
{
    char cmd[16] = "";
    int consumed = 0;
    sscanf(line, "!%15s %n", cmd, &consumed);
    char *arg = line + consumed;
    if(strcmp(cmd, "tick") == 0) advance((uint32_t)atoi(arg));
    else if(strcmp(cmd, "ptr") == 0) {
        int x, y, p;
        if(sscanf(arg, "%d %d %d", &x, &y, &p) == 3) push_pointer(x, y, p != 0);
    }
    else if(strcmp(cmd, "key") == 0) {
        char name[24] = "";
        int count = 1;
        sscanf(arg, "%23s %d", name, &count);
        uint32_t code = key_code(name);
        for(int i = 0; code && i < count && i < 200; i++) push_key(code);
    }
    else if(strcmp(cmd, "text") == 0) {
        const char *t = quoted_arg(arg);
        for(size_t i = 0; t && t[i];) push_key(utf8_next(t, &i));
    }
    else if(strcmp(cmd, "enc") == 0) enc_diff += atoi(arg);
    else if(strcmp(cmd, "encbtn") == 0) push_encoder_button(atoi(arg) != 0);
    else if(strcmp(cmd, "find") == 0) cmd_find(arg);
    else if(strcmp(cmd, "focus") == 0) {
        const char *k = oui_focused_key(ui);
        lv_obj_t *f = lv_group_get_focused(group);
        printf("!focus %s %s\n", k && *k ? k : "-", f && lv_group_get_editing(group) ? "edit" : "nav");
    }
    else if(strcmp(cmd, "dump") == 0) {
        static char buf[1 << 18];
        lv_obj_update_layout(lv_screen_active());
        size_t n = oui_dump(ui, buf, sizeof(buf));
        printf("!dump %s\n", n < sizeof(buf) ? buf : "null");
    }
    else if(strcmp(cmd, "stats") == 0) cmd_stats();
    else if(strcmp(cmd, "host") == 0) cmd_host();
    else if(strcmp(cmd, "snap") == 0) write_ppm(arg);
    else if(strcmp(cmd, "frames") == 0) {
        frames_on = atoi(arg) != 0;
        if(frames_on) {
            lv_obj_invalidate(lv_screen_active());
            lv_refr_now(NULL);
        }
    }
    else if(strcmp(cmd, "profile") == 0) {
        char name[16] = "";
        sscanf(arg, "%15s", name);
        if(!device_host_set_profile(name)) printf("!error unknown profile %s\n", name);
    }
    else if(strcmp(cmd, "link") == 0) {
        linked = atoi(arg) != 0;
        device_host_set_link(linked);
    }
    else if(strcmp(cmd, "sync") == 0) printf("!synced %s\n", arg);
    else if(strcmp(cmd, "quit") == 0) {
#ifndef __EMSCRIPTEN__
        exit(0); /* in a browser the page owns the device's lifetime */
#endif
    }
    else printf("!error unknown command %s\n", cmd);
    fflush(stdout);
}

/* ------------------------------------------------------------------ */

/*
 * Split stdin into simulator commands and protocol bytes. Protocol bytes go to
 * oui_feed() exactly as received, so the renderer does its own line framing
 * and enforces its own max_line, as it would on a UART.
 */
static void handle_input(const char *buf, size_t n)
{
    static enum { AT_START, IN_CMD, IN_PROTO } state = AT_START;
    static char cmd[8192];
    static size_t cmd_len;
    size_t run = 0; /* start of the current protocol run in buf */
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
            if(linked) oui_feed(ui, buf + run, i - run + 1);
            state = AT_START;
        }
    }
    if(state == IN_PROTO && linked) oui_feed(ui, buf + run, n - run); /* partial line: the renderer keeps it */
}

static void setup_screen(void)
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

    mount = lv_obj_create(scr);
    lv_obj_set_height(mount, LV_PCT(100));
    lv_obj_set_flex_grow(mount, 1);
    lv_obj_set_style_radius(mount, 0, 0);
    lv_obj_set_style_border_width(mount, 0, 0);
    lv_obj_set_style_pad_all(mount, 10, 0);
    lv_obj_set_style_pad_row(mount, 10, 0);
    lv_obj_set_layout(mount, LV_LAYOUT_FLEX);
    lv_obj_set_flex_flow(mount, LV_FLEX_FLOW_COLUMN);
    lv_obj_set_scroll_dir(mount, LV_DIR_VER);
}

/* Set up LVGL, the display, the input devices, the host strip and the renderer. */
static int sim_setup(int nodes)
{
    lv_init();
    lv_log_register_print_cb(log_cb);
    fb = calloc((size_t)W * H, 2);
    draw_buf = malloc((size_t)W * DRAW_LINES * 2);
    if(!fb || !draw_buf) return 1;
    lv_display_t *disp = lv_display_create(W, H);
    lv_display_set_color_format(disp, LV_COLOR_FORMAT_RGB565);
    lv_display_set_flush_cb(disp, flush_cb);
    lv_display_set_buffers(disp, draw_buf, NULL, (uint32_t)W * DRAW_LINES * 2, LV_DISPLAY_RENDER_MODE_PARTIAL);

    group = lv_group_create();
    lv_group_set_default(group);
    lv_indev_t *ptr = lv_indev_create();
    lv_indev_set_type(ptr, LV_INDEV_TYPE_POINTER);
    lv_indev_set_read_cb(ptr, pointer_read);
    lv_indev_t *kp = lv_indev_create();
    lv_indev_set_type(kp, LV_INDEV_TYPE_KEYPAD);
    lv_indev_set_read_cb(kp, keypad_read);
    lv_indev_set_group(kp, group);
    lv_indev_t *enc = lv_indev_create();
    lv_indev_set_type(enc, LV_INDEV_TYPE_ENCODER);
    lv_indev_set_read_cb(enc, encoder_read);
    lv_indev_set_group(enc, group);

    setup_screen();

    oui_config_t cfg;
    oui_config_init(&cfg);
    cfg.parent = mount;
    cfg.group = group;
    cfg.send = send_cb;
    cfg.on_event = on_event;
    cfg.max_nodes = (uint16_t)nodes;
    if(keyboard_on) {
        lv_obj_t *kb = lv_keyboard_create(lv_screen_active());
        lv_obj_add_flag(kb, LV_OBJ_FLAG_HIDDEN | LV_OBJ_FLAG_FLOATING);
        lv_obj_set_size(kb, LV_PCT(100), H / 2);
        lv_obj_align(kb, LV_ALIGN_BOTTOM_MID, 0, 0);
        cfg.keyboard = kb;
    }
    ui = oui_create(&cfg);
    if(!ui) {
        fprintf(stderr, "oui_create failed\n");
        return 1;
    }
    lv_timer_handler();
    return 0;
}

/* One real-time step: advance LVGL's clock to the wall clock, run it, send input changes. */
static uint64_t last_ns;
static void realtime_step(void)
{
    uint64_t t = now_ns();
    uint32_t ms = (uint32_t)((t - last_ns) / 1000000ull);
    if(ms) {
        lv_tick_inc(ms);
        last_ns += (uint64_t)ms * 1000000ull;
    }
    uint64_t t0 = now_ns();
    lv_timer_handler();
    render_ns += now_ns() - t0;
    oui_poll(ui);
}

static bool size_ok(int nodes)
{
    return W >= 160 && H >= 120 && W <= 1280 && H <= 800 && nodes >= 1 && nodes <= 1024;
}

#ifdef __EMSCRIPTEN__
/* The browser build: the page calls these instead of running main's loop. Output still goes
 * to stdout, one line per printf; the page hands it to the same driver as the native process. */
EMSCRIPTEN_KEEPALIVE int sim_start(int w, int h, int nodes)
{
    W = w;
    H = h;
    realtime = true;
    if(!size_ok(nodes)) return 2;
    int rc = sim_setup(nodes);
    last_ns = now_ns();
    fflush(stdout);
    return rc;
}

EMSCRIPTEN_KEEPALIVE void sim_input(const char *buf, int n)
{
    handle_input(buf, (size_t)n);
    fflush(stdout);
}

EMSCRIPTEN_KEEPALIVE void sim_step(void)
{
    realtime_step();
    fflush(stdout);
}

int main(void) { return 0; }
#else
int main(int argc, char **argv)
{
    int nodes = 128;
    for(int i = 1; i < argc; i++) {
        if(!strcmp(argv[i], "--width") && i + 1 < argc) W = atoi(argv[++i]);
        else if(!strcmp(argv[i], "--height") && i + 1 < argc) H = atoi(argv[++i]);
        else if(!strcmp(argv[i], "--nodes") && i + 1 < argc) nodes = atoi(argv[++i]);
        else if(!strcmp(argv[i], "--realtime")) realtime = true;
        else if(!strcmp(argv[i], "--keyboard")) keyboard_on = true;
        else {
            fprintf(stderr, "usage: %s [--width N] [--height N] [--nodes N] [--realtime] [--keyboard]\n", argv[0]);
            return 2;
        }
    }
    if(!size_ok(nodes)) {
        fprintf(stderr, "screen or node count out of range\n");
        return 2;
    }
    setvbuf(stdout, NULL, _IOFBF, 1 << 16);
    if(sim_setup(nodes)) return 1;

    char buf[4096];
    last_ns = now_ns();
    for(;;) {
        int timeout = realtime ? 5 : -1;
        struct pollfd pfd = {STDIN_FILENO, POLLIN, 0};
        int r = poll(&pfd, 1, timeout);
        if(r > 0) {
            ssize_t n = read(STDIN_FILENO, buf, sizeof(buf));
            if(n <= 0) break; /* gateway closed the pipe */
            handle_input(buf, (size_t)n);
        }
        if(realtime) realtime_step();
        fflush(stdout);
    }
    oui_destroy(ui);
    return 0;
}
#endif
