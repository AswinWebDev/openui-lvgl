/* A minimal firmware loop around the renderer: create it on a display, feed it a
 * handshake and a batch, print what it answers. Used by `make cmake-check`. */
#include "openui_lvgl.h"
#include <stdio.h>
#include <string.h>
static void send_line(const char *l, size_t n, void *u) { (void)u; printf("%.*s\n", (int)n, l); }
static void flush(lv_display_t *d, const lv_area_t *a, uint8_t *p) { (void)a; (void)p; lv_display_flush_ready(d); }
int main(void) {
    static uint8_t buf[320 * 20 * 2];
    lv_init();
    lv_display_t *d = lv_display_create(320, 240);
    lv_display_set_flush_cb(d, flush);
    lv_display_set_buffers(d, buf, NULL, sizeof(buf), LV_DISPLAY_RENDER_MODE_PARTIAL);
    oui_config_t cfg;
    oui_config_init(&cfg);
    cfg.parent = lv_screen_active();
    cfg.send = send_line;
    oui_ui_t *ui = oui_create(&cfg);
    const char *in = "HELLO 1\nBEGIN 1\nNEW 1 0 0 chart\nSET 1 points 3\nSET 1 s0 1 2 3\nEND 1\n";
    oui_feed(ui, in, strlen(in));
    lv_timer_handler();
    oui_destroy(ui);
    return ui ? 0 : 1;
}
