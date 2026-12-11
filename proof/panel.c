#include "lvgl.h"
#include <stdio.h>
#include <stdlib.h>
#include <stdint.h>
#include <string.h>

enum { WIDTH = 320, HEIGHT = 240, LIMIT = 64 };
static uint32_t pixels[WIDTH * HEIGHT];
static lv_group_t *group;
static struct widget {
    char id[96];
    lv_obj_t *object;
    int slider;
} widgets[LIMIT];
static int used;

static void fail(const char *message) {
    fprintf(stderr, "%s\n", message);
    exit(EXIT_FAILURE);
}
static void flush(lv_display_t *display, const lv_area_t *area, uint8_t *data) {
    (void)area; (void)data;
    lv_display_flush_ready(display);
}
static struct widget *lookup(const char *id) {
    for (int i = 0; i < used; i++)
        if (!strcmp(widgets[i].id, id)) return &widgets[i];
    return NULL;
}
static void upsert(const char *id, const char *value, int slider) {
    struct widget *w = lookup(id);
    if (!w) {
        if (used == LIMIT || strlen(id) >= sizeof(widgets[0].id)) fail("Widget limit");
        w = &widgets[used++];
        strcpy(w->id, id);
        w->slider = slider;
        w->object = slider ? lv_slider_create(lv_screen_active()) : lv_label_create(lv_screen_active());
        if (slider) {
            lv_group_add_obj(group, w->object);
            lv_obj_set_width(w->object, 245);
        }
    }
    if (slider != w->slider) fail("Unsupported widget type change");
    if (slider) lv_slider_set_value(w->object, atoi(value), LV_ANIM_OFF);
    else lv_label_set_text(w->object, value);
}
static void snapshot(const char *name) {
    if (strcmp(name,"before.ppm") && strcmp(name,"after.ppm") && strcmp(name,"result.ppm"))
        fail("Unknown output filename");
    lv_tick_inc(40);
    lv_refr_now(lv_display_get_default());
    FILE *f = fopen(name, "wb");
    if (!f) fail("Could not open snapshot");
    fprintf(f, "P6\n%d %d\n255\n", WIDTH, HEIGHT);
    for (int i = 0; i < WIDTH * HEIGHT; i++) {
        uint32_t p = pixels[i];
        unsigned char rgb[] = {p >> 16, p >> 8, p};
        if (fwrite(rgb, 1, 3, f) != 3) fail("Could not write snapshot");
    }
    if (fclose(f)) fail("Could not close snapshot");
}
int main(void) {
    lv_init();
    lv_display_t *display = lv_display_create(WIDTH, HEIGHT);
    lv_display_set_color_format(display, LV_COLOR_FORMAT_XRGB8888);
    lv_display_set_flush_cb(display, flush);
    lv_display_set_buffers(display, pixels, NULL, sizeof pixels, LV_DISPLAY_RENDER_MODE_FULL);
    group = lv_group_create();
    lv_obj_t *screen = lv_screen_active();
    lv_obj_set_flex_flow(screen, LV_FLEX_FLOW_COLUMN);
    lv_obj_set_style_pad_all(screen, 20, 0);
    lv_obj_set_style_pad_row(screen, 14, 0);
    char line[4096];
    while (fgets(line, sizeof line, stdin)) {
        line[strcspn(line, "\r\n")] = 0;
        char *cmd = line, *id = strchr(cmd, ' ');
        if (!id) fail("Missing argument");
        *id++ = 0;
        char *value = strchr(id, ' ');
        if (value) *value++ = 0;
        if (!strcmp(cmd, "snapshot")) { snapshot(id); continue; }
        if (!strcmp(cmd,"label") || !strcmp(cmd,"slider")) {
            if (!value) fail("Missing value");
            upsert(id, value, !strcmp(cmd,"slider"));
            continue;
        }
        struct widget *w = lookup(id);
        if (!w || !w->slider) fail("Unknown slider");
        if (!strcmp(cmd,"right")) {
            lv_group_focus_obj(w->object);
            lv_group_send_data(group, LV_KEY_RIGHT);
        } else if (!strcmp(cmd,"verify")) {
            if (!value || lv_group_get_focused(group) != w->object ||
                lv_slider_get_value(w->object) != atoi(value)) fail("Lost input or focus");
            fprintf(stderr, "PASS: native slider retained focus and value %d after late widget\n", atoi(value));
        } else fail("Unknown command");
    }
    return ferror(stdin) ? EXIT_FAILURE : EXIT_SUCCESS;
}
