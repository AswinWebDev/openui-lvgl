/**
 * @file openui_lvgl.h
 * OpenUI for LVGL: the device-side renderer.
 *
 * A gateway parses and evaluates OpenUI Lang (see host/ for the reference
 * gateway built on @openuidev/lang-core) and sends this library a bounded,
 * line-based stream of tree updates (PROTOCOL.md). This library turns them into
 * native LVGL widgets, keeps each widget's identity, focus and local edits
 * across updates, and reports user input back as events.
 *
 * Threading: call every function from the thread that runs lv_timer_handler().
 * Never call oui_feed() from inside an LVGL event or the send/on_event callbacks;
 * such a re-entrant call consumes nothing and returns 0.
 *
 * Memory: oui_create() allocates the node pool and the line buffer once, from
 * the LVGL heap. Widgets are allocated by LVGL. Nothing else is allocated, and
 * every limit below is enforced on input from the gateway.
 */
#ifndef OPENUI_LVGL_H
#define OPENUI_LVGL_H

#ifdef __cplusplus
extern "C" {
#endif

#include "lvgl.h"
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#define OUI_PROTOCOL_VERSION 1
#define OUI_VERSION "0.3.0"

typedef struct oui_ui oui_ui_t;

typedef enum {
    OUI_EVENT_CLICK = 1,  /**< A button or list item was activated. */
    OUI_EVENT_CHANGE = 2, /**< An input's value changed: by the user (coalesced per poll, sent
                               to the gateway) or, with `remote` set, by the gateway (local only). */
    OUI_EVENT_STATUS = 3, /**< Gateway stream status changed (local only, never sent). */
} oui_event_kind_t;

/** A user event, delivered to the host callback before it is sent to the gateway. */
typedef struct {
    oui_event_kind_t kind;
    uint32_t seq;          /**< Device event sequence number (0 for STATUS). */
    uint16_t node;         /**< Node id assigned by the gateway. */
    const char *key;       /**< Semantic key from the gateway, e.g. "brightness"; "" if none. */
    const char *widget;    /**< Widget kind name, e.g. "slider". */
    bool remote;           /**< CHANGE applied from the gateway (VAL), not typed by the user. */
    bool is_text;          /**< true: `text` holds the value; false: `value` does. */
    int32_t value;         /**< Numeric value (scaled by 10^decimals) or 0/1 for toggles. */
    int32_t decimals;      /**< Decimal places of `value` for numeric widgets. */
    const char *text;      /**< Text value (input text, selected option key, stream status). */
} oui_event_t;

/** What the device's fonts can draw. Announced in READY; the gateway maps text onto it. */
typedef enum {
    OUI_CHARSET_ASCII = 0,  /**< LVGL's built-in fonts: ASCII, the degree sign, the bullet, LV_SYMBOL_*. */
    OUI_CHARSET_LATIN1 = 1, /**< As ASCII, plus U+00A0..U+00FF (accented letters and signs). */
    OUI_CHARSET_UTF8 = 2,   /**< The firmware's fonts cover the text it expects: send it unchanged. */
} oui_charset_t;

/** Writes one line (without '\n') to the gateway. */
typedef void (*oui_send_cb_t)(const char *line, size_t len, void *user);
/** Local host hook: drive hardware here; runs even when the gateway is offline. */
typedef void (*oui_event_cb_t)(oui_ui_t *ui, const oui_event_t *event, void *user);

typedef struct {
    lv_obj_t *parent;        /**< Container the OpenUI tree mounts into (required). */
    lv_group_t *group;       /**< Focus group for keypad/encoder navigation (optional). */
    lv_obj_t *keyboard;      /**< Optional lv_keyboard shown while a text input is focused. */
    oui_send_cb_t send;      /**< Device -> gateway lines (optional, but needed for events). */
    oui_event_cb_t on_event; /**< Local event hook (optional). */
    void *user;              /**< Passed to send and on_event. */
    uint16_t max_nodes;      /**< Node pool size. Default 128. */
    uint8_t max_depth;       /**< Maximum nesting depth. Default 12. */
    uint16_t max_text;       /**< Maximum bytes of one decoded string. Default 256. */
    uint16_t max_line;       /**< Maximum bytes of one protocol line. Default 1024. */
    uint8_t max_options;     /**< Maximum options of a select or list. Default 24. */
    oui_charset_t charset;   /**< Glyph coverage of the fonts. Default OUI_CHARSET_ASCII. */
} oui_config_t;

typedef struct {
    uint32_t lines;          /**< Protocol lines handled. */
    uint32_t bytes;          /**< Bytes fed. */
    uint32_t ops;            /**< Operations applied. */
    uint32_t rejected;       /**< Operations rejected with ERR. */
    uint32_t overlong;       /**< Lines dropped for exceeding max_line. */
    uint32_t events;         /**< Events sent to the gateway. */
    uint32_t stale_values;   /**< VAL updates ignored because the user edited later. */
    uint32_t batches;        /**< Batches acknowledged. */
    uint32_t reentrant;      /**< Re-entrant oui_feed() calls refused. */
    uint16_t nodes;          /**< Live nodes. */
    uint16_t peak_nodes;     /**< Highest live node count. */
} oui_stats_t;

/** Fill a config with the defaults above; set parent (and send) before oui_create(). */
void oui_config_init(oui_config_t *cfg);

/** Create a renderer. Returns NULL if cfg is invalid or the LVGL heap is exhausted. */
oui_ui_t *oui_create(const oui_config_t *cfg);

/** Delete every widget the renderer created and free the renderer. */
void oui_destroy(oui_ui_t *ui);

/**
 * Feed bytes received from the gateway. Complete lines are handled at once;
 * a partial line is kept until the rest arrives. Returns the bytes consumed
 * (all of them, unless the call was re-entrant).
 */
size_t oui_feed(oui_ui_t *ui, const void *data, size_t len);

/** Handle one complete protocol line (no trailing newline). Returns 0 or a negative error. */
int oui_handle_line(oui_ui_t *ui, const char *line, size_t len);

/** Send coalesced value changes. Call once per main-loop iteration, after lv_timer_handler(). */
void oui_poll(oui_ui_t *ui);

/** Remove every node, as the RESET operation does. */
void oui_reset(oui_ui_t *ui);

/** The interactive widget (or the outer object) of the node with this key, or NULL. */
lv_obj_t *oui_find(oui_ui_t *ui, const char *key);

/** The interactive widget (or the outer object) of the node with this gateway id, or NULL. */
lv_obj_t *oui_find_id(oui_ui_t *ui, uint16_t id);

/** The key of the node whose widget currently has group focus, or NULL. */
const char *oui_focused_key(oui_ui_t *ui);

/** Gateway stream status from the last STREAM op ("idle", "streaming", "done", "cancelled"). */
const char *oui_stream_state(const oui_ui_t *ui);

const oui_stats_t *oui_get_stats(const oui_ui_t *ui);

/**
 * Write a JSON description of the widget tree (kinds, keys, visible props and
 * current values) into buf. Used by tests and the simulator. Returns the
 * length written, or the length needed if it exceeds cap (buf is then cut).
 */
size_t oui_dump(oui_ui_t *ui, char *buf, size_t cap);

#ifdef __cplusplus
}
#endif

#endif /* OPENUI_LVGL_H */
