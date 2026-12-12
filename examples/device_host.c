/**
 * Example firmware glue: see device_host.h.
 */
#include "device_host.h"

#include <math.h>
#include <stdio.h>
#include <string.h>

#define PUMP_MS 3000

/* What each product holds when it powers up (the example programs start from the same values). */
static const device_state_t power_on = {
    .brightness = 40, .kelvin = 4300, .power = true, .stream = "idle", .linked = true,
    .profile = "studio", .fan = 4, .vent_roof = true,
};
static device_state_t state = power_on;

static lv_obj_t *strip;
/* Strip widgets of the current profile (NULL when the profile has none). */
static lv_obj_t *lamp, *lamp_value, *tally_led, *tally_label, *link_label, *stream_label;
static lv_obj_t *fan_blades[3], *fan_value, *vent_led[2], *pump_led, *pump_label;
static lv_obj_t *rec_led, *rec_label;
static lv_timer_t *pump_timer;
static int32_t fan_angle;
static uint32_t rec_started;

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

static void set_led(lv_obj_t *led, bool on)
{
    if(!led) return;
    if(on) lv_led_on(led);
    else lv_led_off(led);
}

static void redraw(void)
{
    if(lamp) {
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
    }
    if(tally_led) {
        set_led(tally_led, state.tally);
        lv_label_set_text(tally_label, state.tally ? (lamp ? "REC" : "on air") : (lamp ? "standby" : "off"));
    }
    if(fan_value) {
        lv_color_t c = state.fan ? lv_palette_main(LV_PALETTE_TEAL) : lv_color_hex(0x3a3f48);
        for(int i = 0; i < 3; i++) lv_obj_set_style_arc_color(fan_blades[i], c, LV_PART_INDICATOR);
        lv_label_set_text_fmt(fan_value, state.fan ? "speed %d" : "stopped", state.fan);
        set_led(vent_led[0], state.vent_north);
        set_led(vent_led[1], state.vent_roof);
        set_led(pump_led, state.pump);
        if(state.pump) lv_label_set_text(pump_label, "watering");
        else if(state.waterings) lv_label_set_text_fmt(pump_label, "idle  x%u", (unsigned)state.waterings);
        else lv_label_set_text(pump_label, "idle");
    }
    if(rec_led) {
        set_led(rec_led, state.recording);
        uint32_t ds = state.rec_ms / 100;
        lv_label_set_text_fmt(rec_label, "%s\n%02u:%02u.%u", state.recording ? "REC" : "STANDBY", (unsigned)(ds / 600),
                              (unsigned)(ds / 10 % 60), (unsigned)(ds % 10));
    }
    if(stream_label) lv_label_set_text(stream_label, state.stream);
    if(link_label) {
        lv_label_set_text(link_label, state.linked ? LV_SYMBOL_OK " gateway" : LV_SYMBOL_CLOSE " offline");
        lv_obj_set_style_text_color(link_label, lv_palette_main(state.linked ? LV_PALETTE_GREEN : LV_PALETTE_RED), 0);
    }
}

/* ─── Strip building blocks ─── */

static lv_obj_t *caption(lv_obj_t *parent, const char *text)
{
    lv_obj_t *l = lv_label_create(parent);
    lv_label_set_text(l, text);
    lv_obj_set_style_text_font(l, &lv_font_montserrat_12, 0);
    lv_obj_set_style_text_color(l, lv_palette_main(LV_PALETTE_GREY), 0);
    return l;
}

static lv_obj_t *small_label(lv_obj_t *parent)
{
    lv_obj_t *l = lv_label_create(parent);
    lv_obj_set_style_text_font(l, &lv_font_montserrat_12, 0);
    lv_obj_set_style_text_align(l, LV_TEXT_ALIGN_CENTER, 0);
    return l;
}

/* A row with an indicator LED and a label; returns the LED, the label in *label. */
static lv_obj_t *led_row(lv_obj_t *parent, lv_color_t color, int size, const char *text, lv_obj_t **label)
{
    lv_obj_t *row = lv_obj_create(parent);
    lv_obj_remove_style_all(row);
    lv_obj_set_size(row, LV_SIZE_CONTENT, LV_SIZE_CONTENT);
    lv_obj_set_flex_flow(row, LV_FLEX_FLOW_ROW);
    lv_obj_set_flex_align(row, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER);
    lv_obj_set_style_pad_column(row, 6, 0);
    lv_obj_t *led = lv_led_create(row);
    lv_obj_set_size(led, size, size);
    lv_led_set_color(led, color);
    lv_obj_t *l = small_label(row);
    lv_label_set_text(l, text);
    if(label) *label = l;
    return led;
}

static void build_studio(void)
{
    caption(strip, "KEY LIGHT");
    lamp = lv_obj_create(strip);
    lv_obj_remove_flag(lamp, LV_OBJ_FLAG_SCROLLABLE);
    lv_obj_set_size(lamp, 64, 64);
    lv_obj_set_style_radius(lamp, LV_RADIUS_CIRCLE, 0);
    lv_obj_set_style_border_width(lamp, 0, 0);
    lv_obj_set_style_margin_ver(lamp, 10, 0);
    lamp_value = small_label(strip);
    caption(strip, "TALLY");
    tally_led = led_row(strip, lv_palette_main(LV_PALETTE_RED), 12, "", &tally_label);
}

/* The fan: three blades (arc segments) that turn at the set speed. */
static void build_greenhouse(void)
{
    caption(strip, "FAN");
    lv_obj_t *fan = lv_obj_create(strip);
    lv_obj_remove_style_all(fan);
    lv_obj_set_size(fan, 62, 62);
    lv_obj_set_style_margin_top(fan, 4, 0);
    for(int i = 0; i < 3; i++) {
        lv_obj_t *a = lv_arc_create(fan);
        lv_obj_set_size(a, 62, 62);
        lv_obj_center(a);
        lv_obj_remove_style(a, NULL, LV_PART_KNOB);
        lv_obj_remove_flag(a, LV_OBJ_FLAG_CLICKABLE);
        lv_obj_set_style_arc_opa(a, LV_OPA_TRANSP, LV_PART_MAIN);
        lv_obj_set_style_arc_width(a, 16, LV_PART_INDICATOR);
        lv_obj_set_style_arc_rounded(a, true, LV_PART_INDICATOR);
        lv_arc_set_bg_angles(a, 0, 360);
        lv_arc_set_angles(a, 0, 55);
        lv_arc_set_rotation(a, i * 120 + fan_angle);
        fan_blades[i] = a;
    }
    lv_obj_t *hub = lv_obj_create(fan);
    lv_obj_remove_style_all(hub);
    lv_obj_set_size(hub, 14, 14);
    lv_obj_center(hub);
    lv_obj_set_style_radius(hub, LV_RADIUS_CIRCLE, 0);
    lv_obj_set_style_bg_opa(hub, LV_OPA_COVER, 0);
    lv_obj_set_style_bg_color(hub, lv_color_hex(0x8a919c), 0);
    fan_value = small_label(strip);
    caption(strip, "VENTS");
    vent_led[0] = led_row(strip, lv_palette_main(LV_PALETTE_LIGHT_BLUE), 10, "North", NULL);
    vent_led[1] = led_row(strip, lv_palette_main(LV_PALETTE_LIGHT_BLUE), 10, "Roof", NULL);
    caption(strip, "PUMP");
    pump_led = led_row(strip, lv_palette_main(LV_PALETTE_BLUE), 10, "", &pump_label);
}

static void build_recorder(void)
{
    caption(strip, "RECORDER");
    rec_led = lv_led_create(strip);
    lv_obj_set_size(rec_led, 34, 34);
    lv_obj_set_style_margin_ver(rec_led, 8, 0);
    lv_led_set_color(rec_led, lv_palette_main(LV_PALETTE_RED));
    rec_label = small_label(strip);
    caption(strip, "TALLY");
    tally_led = led_row(strip, lv_palette_main(LV_PALETTE_RED), 12, "", &tally_label);
}

static void build_status(void)
{
    lv_obj_t *spacer = lv_obj_create(strip);
    lv_obj_remove_style_all(spacer);
    lv_obj_set_flex_grow(spacer, 1);
    caption(strip, "STREAM");
    stream_label = small_label(strip);
    link_label = small_label(strip);
}

/* ─── Timers: the fan turns, the pump runs for a while, the take timer counts ─── */

static void fan_tick(lv_timer_t *t)
{
    (void)t;
    if(!fan_value || state.fan <= 0) return;
    fan_angle = (fan_angle + state.fan * 4) % 360;
    for(int i = 0; i < 3; i++) lv_arc_set_rotation(fan_blades[i], i * 120 + fan_angle);
}

static void pump_done(lv_timer_t *t)
{
    (void)t;
    pump_timer = NULL; /* a one-shot timer deletes itself */
    state.pump = false;
    redraw();
}

static void rec_tick(lv_timer_t *t)
{
    (void)t;
    if(!state.recording) return;
    state.rec_ms = lv_tick_elaps(rec_started);
    if(rec_label) redraw();
}

void device_host_init(lv_obj_t *s)
{
    strip = s;
    lv_obj_set_flex_flow(strip, LV_FLEX_FLOW_COLUMN);
    lv_obj_set_flex_align(strip, LV_FLEX_ALIGN_START, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER);
    lv_obj_set_style_pad_row(strip, 6, 0);
    lv_timer_create(fan_tick, 33, NULL); /* both live as long as the device */
    lv_timer_create(rec_tick, 100, NULL);
    char profile[sizeof(state.profile)];
    snprintf(profile, sizeof(profile), "%s", state.profile);
    device_host_set_profile(profile);
}

bool device_host_set_profile(const char *name)
{
    void (*build)(void) = NULL;
    if(strcmp(name, "studio") == 0) build = build_studio;
    else if(strcmp(name, "greenhouse") == 0) build = build_greenhouse;
    else if(strcmp(name, "recorder") == 0) build = build_recorder;
    else if(strcmp(name, "none") != 0) return false;
    /* Switching product powers it up afresh; the link and stream status carry over. */
    device_state_t keep = state;
    state = power_on;
    memcpy(state.stream, keep.stream, sizeof(state.stream));
    state.linked = keep.linked;
    state.events = keep.events;
    snprintf(state.profile, sizeof(state.profile), "%s", name);
    if(pump_timer) {
        lv_timer_delete(pump_timer);
        pump_timer = NULL;
    }
    if(!strip) return true;
    lv_obj_clean(strip);
    lamp = lamp_value = tally_led = tally_label = link_label = stream_label = NULL;
    fan_blades[0] = fan_blades[1] = fan_blades[2] = fan_value = vent_led[0] = vent_led[1] = NULL;
    pump_led = pump_label = rec_led = rec_label = NULL;
    if(build) {
        build();
        build_status();
        lv_obj_remove_flag(strip, LV_OBJ_FLAG_HIDDEN);
    }
    else lv_obj_add_flag(strip, LV_OBJ_FLAG_HIDDEN); /* bare device: the panel gets the whole screen */
    redraw();
    return true;
}

static int to_int(const oui_event_t *ev)
{
    int v = ev->value;
    for(int i = 0; i < ev->decimals; i++) v /= 10;
    return v;
}

static bool key_is(const oui_event_t *ev, const char *key) { return strcmp(ev->key, key) == 0; }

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
    if(ev->kind == OUI_EVENT_CLICK) {
        /* Keys are the semantic ids the gateway sends: input names or statement ids. */
        if(key_is(ev, "waterNow")) {
            state.pump = true;
            state.waterings++;
            if(pump_timer) lv_timer_reset(pump_timer);
            else {
                pump_timer = lv_timer_create(pump_done, PUMP_MS, NULL);
                lv_timer_set_repeat_count(pump_timer, 1);
            }
        }
        else if(key_is(ev, "start") && !state.recording) {
            state.recording = true;
            state.rec_ms = 0;
            rec_started = lv_tick_get();
        }
        else if(key_is(ev, "stop") && state.recording) {
            state.recording = false;
            state.rec_ms = lv_tick_elaps(rec_started);
        }
        else return;
        redraw();
        return;
    }
    if(ev->kind != OUI_EVENT_CHANGE || ev->is_text) return;
    if(key_is(ev, "brightness")) state.brightness = to_int(ev);
    else if(key_is(ev, "warmth") || key_is(ev, "kelvin")) state.kelvin = to_int(ev);
    else if(key_is(ev, "power")) state.power = ev->value != 0;
    else if(key_is(ev, "tally")) state.tally = ev->value != 0;
    else if(key_is(ev, "fan")) state.fan = to_int(ev);
    else if(key_is(ev, "vents.north")) state.vent_north = ev->value != 0;
    else if(key_is(ev, "vents.roof")) state.vent_roof = ev->value != 0;
    else return;
    redraw();
}

void device_host_set_link(bool linked)
{
    state.linked = linked;
    redraw();
}

const device_state_t *device_host_state(void) { return &state; }
