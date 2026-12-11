/**
 * Example firmware glue for a small studio controller: a key light (brightness,
 * colour temperature, power) and a tally light. On hardware the setters below
 * would drive PWM and GPIO; here they redraw a native preview strip.
 *
 * The glue only listens to the renderer's local event callback, so the light
 * keeps responding to the panel when the gateway link is down.
 */
#ifndef DEVICE_HOST_H
#define DEVICE_HOST_H

#include "openui_lvgl.h"

typedef struct {
    int brightness; /* percent, 0..100 */
    int kelvin;     /* colour temperature */
    bool power;
    bool tally;
    char stream[16];
    bool linked;    /* gateway link up */
    uint32_t events;
} device_state_t;

/* Build the preview strip inside `strip` (a column on the left of the screen). */
void device_host_init(lv_obj_t *strip);

/* Renderer event hook: pass to oui_config_t.on_event. */
void device_host_on_event(oui_ui_t *ui, const oui_event_t *ev, void *user);

/* Gateway link state shown in the strip (the simulator's "unplug" switch). */
void device_host_set_link(bool linked);

const device_state_t *device_host_state(void);

#endif
