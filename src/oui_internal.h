/**
 * Internal definitions shared by the protocol core (openui_lvgl.c) and the
 * native widget set (oui_widgets.c). Not part of the public API.
 */
#ifndef OUI_INTERNAL_H
#define OUI_INTERNAL_H

#include "openui_lvgl.h"

#define OUI_KEY_MAX 32   /* bytes of a node key, including the terminator */
#define OUI_UNIT_MAX 8   /* bytes of a numeric unit suffix, including the terminator */

/* Error codes; their names are the first word of an ERR line (PROTOCOL.md). */
enum {
    OUI_OK = 0,
    OUI_E_SYNTAX = -1,    /* malformed line or token */
    OUI_E_OP = -2,        /* unknown operation */
    OUI_E_ID = -3,        /* unknown or invalid node id */
    OUI_E_EXISTS = -4,    /* NEW with an id that is in use */
    OUI_E_PARENT = -5,    /* parent missing or not a container */
    OUI_E_DEPTH = -6,     /* nesting deeper than max_depth */
    OUI_E_NODES = -7,     /* node pool exhausted */
    OUI_E_TEXT = -8,      /* string longer than max_text */
    OUI_E_CYCLE = -9,     /* MOVE under its own subtree */
    OUI_E_KIND = -10,     /* unknown widget kind */
    OUI_E_PROP = -11,     /* property not valid for the kind */
    OUI_E_VALUE = -12,    /* value out of range or of the wrong type */
    OUI_E_MEMORY = -13,   /* LVGL heap exhausted */
    OUI_E_LINE = -14,     /* line longer than max_line */
    OUI_E_BUSY = -15,     /* re-entrant call */
};

typedef struct {
    char *s;      /* NUL-terminated, decoded in place */
    uint16_t len; /* bytes, without the terminator */
    bool quoted;  /* came from a "string" token */
} oui_tok_t;

/* Kind flags. */
#define OUI_KIND_CONTAINER 0x01 /* accepts child nodes */
#define OUI_KIND_VALUE 0x02     /* has a user-editable value (VAL, change events) */
#define OUI_KIND_TEXT 0x04      /* the value is text, not a number */
#define OUI_KIND_FILL 0x08      /* takes the full width of a column parent */
#define OUI_KIND_FIXED 0x10     /* keeps the size it gives itself, even in a row */

/* Node flags. */
#define OUI_N_PENDING 0x01 /* a coalesced change waits for oui_poll() */
#define OUI_N_ROW 0x02     /* box lays children out in a row */
#define OUI_N_TITLED 0x04  /* box has a title label and a separate content object */
#define OUI_N_HASVAL 0x08  /* select/list has a selected option */
#define OUI_N_DISABLED 0x10

typedef struct oui_node oui_node_t;

struct oui_node {
    oui_ui_t *ui;
    uint16_t id;            /* 0 marks a free slot */
    uint8_t kind;           /* index into the kind table */
    uint8_t depth;          /* 1 for nodes mounted directly in the parent container */
    uint8_t flags;
    uint8_t variant;        /* kind-specific style variant */
    uint8_t dec;            /* decimals of numeric values */
    uint8_t nopts;          /* options of a select or list */
    uint8_t grow;           /* flex grow inside a row */
    oui_node_t *parent;     /* logical tree */
    oui_node_t *first;
    oui_node_t *next;
    oui_node_t *next_pending;
    lv_obj_t *obj;          /* outer object; deleting it deletes the node's widgets */
    lv_obj_t *content;      /* where child nodes are placed (containers) */
    lv_obj_t *focus;        /* the interactive object, NULL for display-only kinds */
    lv_obj_t *label;        /* title/header label, kind-specific */
    lv_obj_t *aux;          /* value or error label, kind-specific */
    int32_t min, max, step; /* numeric widgets, scaled by 10^dec */
    uint32_t local_seq;     /* sequence number of the last local edit sent */
    char *opts;             /* option keys, NUL separated (LVGL heap) */
    char *text2;            /* placeholder kept alive for lv_dropdown_set_text (LVGL heap) */
    char key[OUI_KEY_MAX];
    char unit[OUI_UNIT_MAX];
};

/* A bounded JSON writer for oui_dump(). */
typedef struct {
    char *buf;
    size_t cap;
    size_t len; /* may exceed cap: the length that would have been written */
} oui_writer_t;

void oui_w_raw(oui_writer_t *w, const char *s);
void oui_w_str(oui_writer_t *w, const char *s); /* JSON string with quotes */
void oui_w_int(oui_writer_t *w, int32_t v);
void oui_w_key(oui_writer_t *w, const char *k); /* ,"k": */

typedef struct {
    const char *name;
    uint8_t flags;
    void (*create)(oui_node_t *n, lv_obj_t *parent);
    int (*set)(oui_node_t *n, const char *prop, oui_tok_t *v, int nv);
    int (*value)(oui_node_t *n, const oui_tok_t *v);       /* VAL; may be NULL */
    void (*read)(oui_node_t *n, oui_event_t *ev);          /* current value for events */
    void (*dump)(oui_node_t *n, oui_writer_t *w);          /* ,"prop":value pairs */
    int (*focusables)(oui_node_t *n, lv_obj_t **out, int cap);
    void (*release)(oui_node_t *n);                       /* free node-owned memory */
} oui_kind_t;

extern const oui_kind_t oui_kinds[];
extern const int oui_kind_count;
int oui_kind_find(const char *name);

/* Services the widgets use from the core. */
const oui_config_t *oui_cfg(const oui_ui_t *ui);
bool oui_quiet(const oui_ui_t *ui);
void oui_set_quiet(oui_ui_t *ui, bool quiet);
void oui_mark_change(oui_node_t *n);
void oui_emit_click(oui_node_t *n);
void oui_focus_dirty(oui_ui_t *ui);

/* Token helpers. */
bool oui_tok_int(const oui_tok_t *t, int32_t *out);
bool oui_tok_bool(const oui_tok_t *t, bool *out);
bool oui_tok_is(const oui_tok_t *t, const char *word);

/* Layout helper: size a node's outer object for its parent's direction. */
void oui_layout_child(oui_node_t *n);

/* A visible ring on the focused widget, so keypad and encoder users see the target. */
void oui_focus_ring(lv_obj_t *obj);

#endif /* OUI_INTERNAL_H */
