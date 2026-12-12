/**
 * Example firmware glue for the simulator's device panels. Each profile is the
 * firmware of one small product, drawn as a native preview strip on the left of
 * the screen:
 *
 *   studio      a key light (brightness, colour temperature, power) and a tally light
 *   greenhouse  a fan (speed), two vents and a watering pump
 *   recorder    a recording light with a take timer, and a tally light
 *   none        a bare device: no strip, the panel gets the whole screen
 *
 * On hardware the setters would drive PWM, relays and GPIO; here they redraw the
 * strip. The glue only listens to the renderer's local event callback, so the
 * hardware keeps responding to the panel when the gateway link is down.
 */
#ifndef DEVICE_HOST_H
#define DEVICE_HOST_H

#include "openui_lvgl.h"

typedef struct {
    int brightness; /* studio: percent, 0..100 */
    int kelvin;     /* studio: colour temperature */
    bool power;
    bool tally;
    char stream[16];
    bool linked;    /* gateway link up */
    uint32_t events;
    char profile[12];
    int fan;             /* greenhouse: fan speed 0..10 */
    bool vent_north;
    bool vent_roof;
    bool pump;           /* greenhouse: watering in progress */
    uint32_t waterings;
    bool recording;      /* recorder: take running */
    uint32_t rec_ms;     /* recorder: length of the current or last take */
} device_state_t;

/* Build the preview strip inside `strip` (a column on the left of the screen). */
void device_host_init(lv_obj_t *strip);

/* Switch the simulated product: "studio", "greenhouse", "recorder" or "none".
 * Returns false for an unknown name (the profile is then unchanged). */
bool device_host_set_profile(const char *name);

/* Renderer event hook: pass to oui_config_t.on_event. */
void device_host_on_event(oui_ui_t *ui, const oui_event_t *ev, void *user);

/* Gateway link state shown in the strip (the simulator's "unplug" switch). */
void device_host_set_link(bool linked);

const device_state_t *device_host_state(void);

#endif
