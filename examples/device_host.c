/**
 * Example firmware glue: see device_host.h.
 */
#include "device_host.h"

#include <math.h>
#include <stdio.h>
#include <string.h>

static device_state_t state = {40, 4300, true, false, "idle", true, 0};
static lv_obj_t *lamp, *lamp_value, *tally_led, *tally_label, *link_label, *stream_label;

/* Approximate black-body colour of a lamp at `kelvin` (Tanner Helland's fit). */
static lv_color_t kelvin_to_rgb(int kelvin)
{
    /* Floating-point fit, accurate enough for a preview between 1000 K and 10000 K. */
    int t = kelvin / 100;
    int r, g, b;
    if(t <= 66) {
        r = 255;
        g = t < 10 ? 60 : (int)(99.47 * log((double)t) - 161.12);
    }
    else {
        r = (int)(329.70 * pow((double)(t - 60), -0.1332));
        g = (int)(288.12 * pow((double)(t - 60), -0.0755));
    }
    if(t >= 66) b = 255;
    else if(t <= 19) b = 0;
    else b = (int)(138.52 * log((double)(t - 10)) - 305.04);
    r = r < 0 ? 0 : r > 255 ? 255 : r;
    g = g < 0 ? 0 : g > 255 ? 255 : g;
    b = b < 0 ? 0 : b > 255 ? 255 : b;
    return lv_color_make((uint8_t)r, (uint8_t)g, (uint8_t)b);
}

static void redraw(void)
{
    if(!lamp) return;
    lv_color_t c = kelvin_to_rgb(state.kelvin);
    int level = state.power ? state.brightness : 0;
    lv_opa_t opa = (lv_opa_t)(40 + level * 215 / 100);
    /* The lamp face: its colour temperature, dimmed towards black with the level. */
    lv_color_t face = lv_color_mix(c, lv_color_hex(0x15171c), (uint8_t)(70 + level * 185 / 100));
    lv_obj_set_style_bg_color(lamp, state.power ? face : lv_color_hex(0x30343c), 0);
    lv_obj_set_style_bg_opa(lamp, LV_OPA_COVER, 0);
    lv_obj_set_style_shadow_color(lamp, c, 0);
    lv_obj_set_style_shadow_width(lamp, state.power ? 4 + level * 20 / 100 : 0, 0);
    lv_obj_set_style_shadow_spread(lamp, state.power ? level / 20 : 0, 0);
    lv_obj_set_style_shadow_opa(lamp, opa, 0);
    lv_label_set_text_fmt(lamp_value, "%s\n%d%%  %dK", state.power ? "ON" : "OFF", state.brightness, state.kelvin);
    if(state.tally) {
        lv_led_on(tally_led);
        lv_label_set_text(tally_label, "REC");
    }
    else {
        lv_led_off(tally_led);
        lv_label_set_text(tally_label, "standby");
    }
    lv_label_set_text(stream_label, state.stream);
    lv_label_set_text(link_label, state.linked ? LV_SYMBOL_OK " gateway" : LV_SYMBOL_CLOSE " offline");
    lv_obj_set_style_text_color(link_label, lv_palette_main(state.linked ? LV_PALETTE_GREEN : LV_PALETTE_RED), 0);
}

static lv_obj_t *caption(lv_obj_t *parent, const char *text)
{
    lv_obj_t *l = lv_label_create(parent);
    lv_label_set_text(l, text);
    lv_obj_set_style_text_font(l, &lv_font_montserrat_12, 0);
    lv_obj_set_style_text_color(l, lv_palette_main(LV_PALETTE_GREY), 0);
    return l;
}

void device_host_init(lv_obj_t *strip)
{
    lv_obj_set_flex_flow(strip, LV_FLEX_FLOW_COLUMN);
    lv_obj_set_flex_align(strip, LV_FLEX_ALIGN_START, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER);
    lv_obj_set_style_pad_row(strip, 6, 0);
    caption(strip, "KEY LIGHT");
    lamp = lv_obj_create(strip);
    lv_obj_remove_flag(lamp, LV_OBJ_FLAG_SCROLLABLE);
    lv_obj_set_size(lamp, 64, 64);
    lv_obj_set_style_radius(lamp, LV_RADIUS_CIRCLE, 0);
    lv_obj_set_style_border_width(lamp, 0, 0);
    lv_obj_set_style_margin_ver(lamp, 10, 0);
    lamp_value = lv_label_create(strip);
    lv_obj_set_style_text_align(lamp_value, LV_TEXT_ALIGN_CENTER, 0);
    lv_obj_set_style_text_font(lamp_value, &lv_font_montserrat_12, 0);
    caption(strip, "TALLY");
    lv_obj_t *row = lv_obj_create(strip);
    lv_obj_remove_style_all(row);
    lv_obj_set_size(row, LV_SIZE_CONTENT, LV_SIZE_CONTENT);
    lv_obj_set_flex_flow(row, LV_FLEX_FLOW_ROW);
    lv_obj_set_flex_align(row, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER);
    lv_obj_set_style_pad_column(row, 6, 0);
    tally_led = lv_led_create(row);
    lv_obj_set_size(tally_led, 12, 12);
    lv_led_set_color(tally_led, lv_palette_main(LV_PALETTE_RED));
    tally_label = lv_label_create(row);
    lv_obj_set_style_text_font(tally_label, &lv_font_montserrat_12, 0);
    lv_obj_t *spacer = lv_obj_create(strip);
    lv_obj_remove_style_all(spacer);
    lv_obj_set_flex_grow(spacer, 1);
    caption(strip, "STREAM");
    stream_label = lv_label_create(strip);
    lv_obj_set_style_text_font(stream_label, &lv_font_montserrat_12, 0);
    link_label = lv_label_create(strip);
    lv_obj_set_style_text_font(link_label, &lv_font_montserrat_12, 0);
    redraw();
}

static int to_int(const oui_event_t *ev)
{
    int v = ev->value;
    for(int i = 0; i < ev->decimals; i++) v /= 10;
    return v;
}

void device_host_on_event(oui_ui_t *ui, const oui_event_t *ev, void *user)
{
    (void)ui;
    (void)user;
    if(ev->kind == OUI_EVENT_STATUS) {
        snprintf(state.stream, sizeof(state.stream), "%s", ev->text);
        redraw();
        return;
    }
    if(!ev->remote) state.events++;
    if(ev->kind != OUI_EVENT_CHANGE) return;
    /* Keys are the semantic ids the gateway sends: input names or statement ids. */
    if(strcmp(ev->key, "brightness") == 0 && !ev->is_text) state.brightness = to_int(ev);
    else if((strcmp(ev->key, "warmth") == 0 || strcmp(ev->key, "kelvin") == 0) && !ev->is_text)
        state.kelvin = to_int(ev);
    else if(strcmp(ev->key, "power") == 0 && !ev->is_text) state.power = ev->value != 0;
    else if(strcmp(ev->key, "tally") == 0 && !ev->is_text) state.tally = ev->value != 0;
    else return;
    redraw();
}

void device_host_set_link(bool linked)
{
    state.linked = linked;
    redraw();
}

const device_state_t *device_host_state(void) { return &state; }
