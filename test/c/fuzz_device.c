/**
 * Protocol fuzzer for the device renderer. Feeds a mix of grammar-based
 * operations (valid and invalid ids, parents, kinds, props and values),
 * mutated lines and raw bytes, interleaved with native user input on random
 * widgets and LVGL time. Checks that the renderer never crashes (run it under
 * ASan/UBSan: `make asan`), that every line it sends is well formed, and that
 * the LVGL heap comes back to the same level after each RESET.
 *
 *   fuzz-device [iterations] [seed]
 */
#include "openui_lvgl.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static uint64_t rng_state = 0x9e3779b97f4a7c15ull;
static uint32_t rnd(void)
{
    rng_state ^= rng_state << 13;
    rng_state ^= rng_state >> 7;
    rng_state ^= rng_state << 17;
    return (uint32_t)rng_state;
}
static uint32_t below(uint32_t n) { return n ? rnd() % n : 0; }

static int bad_output;
static unsigned long out_lines;

static void send_cb(const char *line, size_t len, void *user)
{
    (void)user;
    out_lines++;
    static const char *const words[] = {"READY ", "ACK ", "PONG ", "EV ", "ERR "};
    bool ok = false;
    for(size_t i = 0; i < sizeof(words) / sizeof(words[0]); i++)
        if(len >= strlen(words[i]) && memcmp(line, words[i], strlen(words[i])) == 0) ok = true;
    for(size_t i = 0; i < len; i++)
        if(line[i] == '\n' || line[i] == '\0') ok = false;
    if(!ok && bad_output++ < 5) fprintf(stderr, "malformed output line: %.*s\n", (int)len, line);
}

static void flush_cb(lv_display_t *d, const lv_area_t *a, uint8_t *p)
{
    (void)a;
    (void)p;
    lv_display_flush_ready(d);
}

static const char *const kinds[] = {"box", "text", "button", "slider", "knob", "switch", "check", "input", "select",
                                    "list", "progress", "led", "spinner", "metric", "diag", "divider", "chart", "pie",
                                    "table", "tabs", "matrix", "pad", "bogus", ""};
static const char *const props[] = {"key", "text", "label", "variant", "dir", "gap", "pad", "align", "cross", "style",
                                    "title", "wrap", "scroll", "range", "unit", "value", "placeholder", "mode",
                                    "maxlen", "error", "opts", "on", "color", "hidden", "disabled", "grow", "type",
                                    "points", "s0", "s1", "s3", "s4", "nseries", "labels", "legend", "height",
                                    "slices", "donut", "cols", "rows", "r0", "r1", "r31", "r32", "r63", "r64", "titles",
                                    "selected", "cell", "shape", "pal", "center", "nope"};
static const char *const words[] = {"row", "column", "card", "plain", "title", "body", "caption", "metric", "danger",
                                    "password", "number", "multiline", "center", "between", "red", "#ff8800", "1",
                                    "0", "-5", "40", "100000", "-2147483648", "2147483648", "2147483647", "x", "tag",
                                    "none", "bar", "line", "area", "64", "65", "dot", "square", "32", "4", "48",
                                    "\"0123456789\"", "\"..9.\"", "\"up\"", "\"ok\""};

static void rand_string(char *out, size_t cap)
{
    size_t len = below(8) == 0 ? below(400) : below(24);
    size_t n = 0;
    out[n++] = '"';
    for(size_t i = 0; i < len && n + 6 < cap; i++) {
        uint32_t r = below(20);
        if(r == 0) n += (size_t)snprintf(out + n, cap - n, "\\x%02x", below(256));
        else if(r == 1) n += (size_t)snprintf(out + n, cap - n, "\\%c", "nrt\"\\q"[below(6)]);
        else if(r == 2) out[n++] = (char)(0xc0 + below(0x40)); /* stray UTF-8 */
        else out[n++] = (char)(' ' + 1 + below(90));
    }
    if(below(30)) out[n++] = '"';
    out[n] = '\0';
}

static void rand_value(char *out, size_t cap)
{
    switch(below(4)) {
        case 0: rand_string(out, cap); break;
        case 1: snprintf(out, cap, "%s", words[below(sizeof(words) / sizeof(words[0]))]); break;
        case 2: snprintf(out, cap, "%d %d %d %d", (int)below(200) - 50, (int)below(400), (int)below(20), (int)below(8)); break;
        default: {
            size_t n = 0;
            int pairs = (int)below(30);
            for(int i = 0; i < pairs && n + 64 < cap; i++) {
                rand_string(out + n, 48);
                n = strlen(out);
                out[n++] = ' ';
                out[n] = '\0';
            }
        }
    }
}

static void make_line(char *line, size_t cap)
{
    char v[2048];
    uint32_t id = 1 + below(40), parent = below(3) ? below(41) : 0, index = below(12);
    switch(below(12)) {
        case 0:
        case 1:
        case 2: snprintf(line, cap, "NEW %u %u %u %s", id, parent, index, kinds[below(sizeof(kinds) / sizeof(kinds[0]))]); break;
        case 3:
        case 4:
        case 5:
            rand_value(v, sizeof(v));
            snprintf(line, cap, "SET %u %s %s", id, props[below(sizeof(props) / sizeof(props[0]))], v);
            break;
        case 6:
            rand_value(v, sizeof(v));
            snprintf(line, cap, "VAL %u %s %u", id, v, below(1000));
            break;
        case 7: snprintf(line, cap, "MOVE %u %u %u", id, parent, index); break;
        case 8: snprintf(line, cap, "DEL %u", id); break;
        case 9: snprintf(line, cap, "%s %u", below(2) ? "FOCUS" : "END", id); break;
        case 10: snprintf(line, cap, "%s", below(20) ? "STREAM done" : "RESET"); break;
        default: {
            size_t n = below((uint32_t)cap - 1);
            for(size_t i = 0; i < n; i++) line[i] = (char)below(256);
            line[n] = '\0';
            return;
        }
    }
    if(below(6) == 0) { /* mutate */
        size_t n = strlen(line);
        for(int k = 0; k < 3 && n; k++) line[below((uint32_t)n)] = (char)below(256);
        if(below(2)) line[below((uint32_t)n + 1)] = '\0';
    }
}

static void poke(oui_ui_t *ui, lv_group_t *g)
{
    lv_obj_t *o = oui_find_id(ui, (uint16_t)(1 + below(40)));
    switch(below(5)) {
        case 0:
            if(o) lv_obj_send_event(o, LV_EVENT_VALUE_CHANGED, NULL);
            break;
        case 1:
            if(o) lv_obj_send_event(o, LV_EVENT_CLICKED, NULL);
            break;
        case 2: {
            static const uint32_t keys[] = {LV_KEY_RIGHT, LV_KEY_LEFT, LV_KEY_UP, LV_KEY_DOWN, LV_KEY_ENTER,
                                            LV_KEY_BACKSPACE, 'a', 'Z', '7', LV_KEY_ESC};
            lv_group_send_data(g, keys[below(10)]);
            break;
        }
        case 3: lv_group_focus_next(g); break;
        default:
            if(o) lv_group_focus_obj(o);
    }
}

int main(int argc, char **argv)
{
    long iterations = argc > 1 ? atol(argv[1]) : 20000;
    if(argc > 2) rng_state ^= (uint64_t)atoll(argv[2]) * 0x100000001b3ull;
    lv_init();
    static uint8_t buf[320 * 20 * 2];
    lv_display_t *d = lv_display_create(320, 240);
    lv_display_set_color_format(d, LV_COLOR_FORMAT_RGB565);
    lv_display_set_flush_cb(d, flush_cb);
    lv_display_set_buffers(d, buf, NULL, sizeof(buf), LV_DISPLAY_RENDER_MODE_PARTIAL);
    lv_group_t *g = lv_group_create();
    lv_obj_t *mount = lv_obj_create(lv_screen_active());
    lv_obj_set_size(mount, LV_PCT(100), LV_PCT(100));

    oui_config_t cfg;
    oui_config_init(&cfg);
    cfg.parent = mount;
    cfg.group = g;
    cfg.send = send_cb;
    cfg.max_nodes = 32; /* small, so the pool limit is hit often */
    cfg.max_depth = 6;
    cfg.max_line = 512;
    oui_ui_t *ui = oui_create(&cfg);
    if(!ui) return 1;

    size_t warm_blocks = 0;
    int heap_growth = 0;
    char line[1100];
    for(long it = 0; it < iterations; it++) {
        make_line(line, sizeof(line));
        size_t n = strlen(line);
        line[n++] = '\n';
        /* Deliver in random fragments, as a UART would. */
        for(size_t at = 0; at < n;) {
            size_t k = 1 + below(64);
            if(k > n - at) k = n - at;
            oui_feed(ui, line + at, k);
            at += k;
        }
        if(below(8) == 0) poke(ui, g);
        if(below(16) == 0) {
            lv_tick_inc(5 + below(30));
            lv_timer_handler();
        }
        oui_poll(ui);
        if(it % 2000 == 1999) {
            oui_feed(ui, "\nRESET\n", 7);
            for(int t = 0; t < 200; t++) {
                lv_tick_inc(5);
                lv_timer_handler();
            }
            lv_mem_monitor_t m;
            lv_mem_monitor(&m);
            if(!warm_blocks) warm_blocks = m.used_cnt;
            else if(m.used_cnt > warm_blocks + 2) {
                heap_growth++;
                fprintf(stderr, "heap blocks after RESET: %zu (first %zu)\n", (size_t)m.used_cnt, warm_blocks);
            }
            if(oui_get_stats(ui)->nodes) {
                heap_growth++;
                fprintf(stderr, "%u nodes left after RESET\n", oui_get_stats(ui)->nodes);
            }
        }
    }
    const oui_stats_t *s = oui_get_stats(ui);
    printf("%s: %ld iterations, %u lines, %u ops applied, %u rejected, %u overlong, %u events, peak %u nodes, "
           "%lu output lines\n",
           bad_output || heap_growth ? "FAIL" : "PASS", iterations, s->lines, s->ops, s->rejected, s->overlong,
           s->events, s->peak_nodes, out_lines);
    oui_destroy(ui);
    return bad_output || heap_growth ? 1 : 0;
}
